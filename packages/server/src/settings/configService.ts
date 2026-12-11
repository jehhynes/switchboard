import { watch } from 'node:fs';
import type { FSWatcher } from 'node:fs';
import { homedir } from 'node:os';
import type { LogLevel } from '@volant/domain/contract/log';
import type { ProviderDeclarations } from '@volant/domain/contract/provider';
import type { PluginRegistry, PluginSet } from '../sources/plugins.js';
import { configOf, filePluginPaths, movedSettings, readSettingsText, repoFolderIssues, settingsPath, writeAtomic } from './config.js';
import type { Config, SettingsText } from './config.js';

const RELOAD_DEBOUNCE_MS = 300;

export interface ConfigServiceDeps {
  /** The folder holding settings.json. */
  configDir: string;
  providers: ProviderDeclarations;
  /** The source plugins: the set in force, and the sets a file names. */
  plugins: Pick<PluginRegistry, 'current' | 'resolve'>;
  /** The default repository each source's tickets record, which the file may not change. */
  recorded(): Readonly<Record<string, string>>;
  /** The repositories with tickets in each source, which a repo root pattern moves into `repos`. */
  stored(): Readonly<Record<string, readonly string[]>>;
  log(line: string, level?: LogLevel): void;
  /** Writes settings.json's moved text; tests replace it. */
  write?(text: string): void;
  /** The folder a leading `~` in a moved repo root stands for; the user's home folder when left out. */
  home?: string;
}

/**
 * The settings and playbooks in force, read from settings.json, which is read again when it changes, with the source plugins it names;
 * each reload is told to the listeners in the order they were added.
 */
export class ConfigService {
  private config: Config;
  private readonly listeners: ((config: Config, before: Config) => void)[] = [];
  private watcher: FSWatcher | null = null;
  private pending: NodeJS.Timeout | undefined;
  /** Counts changes, so a reload whose plugins import while a later change waits for its own applies nothing. */
  private reloads = 0;
  /** Set once the server stops, so a reload still importing plugins applies nothing. */
  private stopped = false;
  /** Set once this server wrote settings.json with its repo roots moved, so the bell keeps saying so after the reload the write causes. */
  private moved = false;

  /** Reads settings.json, moving its old keys once (its repo roots into `repos`, the background's Dim and Blur to the dark scheme's), and puts the plugins it names in force. */
  static async open(deps: ConfigServiceDeps & { plugins: PluginRegistry }): Promise<ConfigService> {
    let read = readSettingsText(deps.configDir);

    // Read until the file is the same after its plugins import, so the plugins and settings agree and a move never overwrites a newer change;
    // the watcher starts later, so it would not tell of a change made meanwhile.
    for (;;) {
      await deps.plugins.use(filePluginPaths(read, deps.providers) ?? []);

      const again = readSettingsText(deps.configDir);

      if (!('text' in read && 'text' in again && again.text !== read.text)) {
        break;
      }

      read = again;
    }

    const loaded = loadMoving(deps, read, undefined, deps.plugins.current);
    const service = new ConfigService(deps, loaded.config);

    service.moved = loaded.wrote;
    return service;
  }

  constructor(
    private readonly deps: ConfigServiceDeps,
    config: Config,
  ) {
    this.config = config;
    this.logWarnings();
  }

  current(): Config {
    return this.config;
  }

  /** Calls `listener` with the new config and the one before at each reload. */
  onReload(listener: (config: Config, before: Config) => void): void {
    this.listeners.push(listener);
  }

  /** Puts `next` in force and tells the listeners. */
  apply(next: Config): void {
    const before = this.config;

    this.config = next;
    this.logWarnings();

    for (const listener of this.listeners) {
      listener(next, before);
    }
  }

  /** Watches settings.json, reloading it a moment after each change. */
  start(): void {
    this.watcher = watch(this.deps.configDir, (_event, file) => file === 'settings.json' && this.reload());
  }

  stop(): void {
    this.stopped = true;
    clearTimeout(this.pending);
    this.watcher?.close();
  }

  private reload(): void {
    clearTimeout(this.pending);
    const generation = ++this.reloads;
    this.pending = setTimeout(async () => {
      // One read, so the plugins resolved and the settings and playbooks loaded are of the same file, and apply together.
      const read = readSettingsText(this.deps.configDir);
      const paths = filePluginPaths(read, this.deps.providers);
      const resolved = paths === null ? this.deps.plugins.current : await this.deps.plugins.resolve(paths);

      // The file changed while the plugins were imported; the change's own reload applies the newer file.
      if (generation !== this.reloads || this.stopped) {
        return;
      }

      // The watcher can tell of a change only after the import ends, or not at all, so the file is read again, and a newer text is reloaded
      // here; a read that fails is no evidence of a change.
      const again = readSettingsText(this.deps.configDir);

      if ('text' in read && 'text' in again && again.text !== read.text) {
        this.reload();
        return;
      }

      const loaded = loadMoving(this.deps, read, this.config, resolved);

      this.moved ||= loaded.wrote;

      const next = this.moved && loaded.config.repoMove === undefined ? { ...loaded.config, repoMove: { written: true as const } } : loaded.config;

      // A rejected file keeps the settings in force, and with them their plugins.
      if (next.settingsError === null) {
        this.deps.plugins.current = resolved;
      }

      this.apply(next);
    }, RELOAD_DEBOUNCE_MS);
  }

  private logWarnings(): void {
    for (const warning of this.config.settingsWarnings) {
      this.deps.log(`settings: settings.json: ${warning}`, 'warn');
    }
  }
}

/** {@link loadMoved}, with a warning for each listed folder that holds no checkout. */
function loadMoving(deps: ConfigServiceDeps, read: SettingsText, previous: Config | undefined, plugins: PluginSet): { config: Config; wrote: boolean } {
  const loaded = loadMoved(deps, read, previous, plugins);
  const { config } = loaded;
  // A listed folder without a checkout only warns, so the file still loads: that repository's starts fail, and other work goes on.
  const folders = config.settingsError === null ? repoFolderIssues(config.settings.repos, config.settings.repos) : [];

  return folders.length === 0 ? loaded : { ...loaded, config: { ...config, settingsWarnings: [...config.settingsWarnings, ...folders.map((issue) => issue.message)] } };
}

/**
 * The settings of `read`, after moving its old keys ({@link movedSettings}) and writing the moved text, all in one synchronous step, and whether it
 * wrote moved repo roots: a refused move keeps `previous` with why; a failed write loads the moved text from memory and says why it was not written.
 */
function loadMoved(deps: ConfigServiceDeps, read: SettingsText, previous: Config | undefined, plugins: PluginSet): { config: Config; wrote: boolean } {
  const { providers } = deps;
  const recorded = deps.recorded();
  const moved = movedSettings(read, providers, recorded, plugins, deps.stored(), deps.home ?? homedir());

  if (moved === null) {
    return { config: configOf(read, providers, previous, recorded, plugins), wrote: false };
  }

  if ('refused' in moved) {
    return { config: { ...configOf(read, providers, previous, recorded, plugins), settingsError: moved.refused, settingsWarnings: [] }, wrote: false };
  }

  const config = configOf({ text: moved.text }, providers, previous, recorded, plugins);

  try {
    (deps.write ?? ((text: string) => writeAtomic(settingsPath(deps.configDir), text)))(moved.text);
  } catch (error) {
    return { config: { ...config, repoMove: { unwritten: `settings.json could not be rewritten: ${(error as Error).message}` } }, wrote: false };
  }

  for (const line of moved.lines) {
    deps.log(`settings: settings.json: ${line}`, 'warn');
  }

  // Only moved repo roots are told on the bell; the background's moved Dim and Blur only log.
  return moved.repos ? { config: { ...config, repoMove: { written: true } }, wrote: true } : { config, wrote: false };
}
