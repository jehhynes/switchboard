import { watch } from 'node:fs';
import type { FSWatcher } from 'node:fs';
import type { LogLevel } from '@switchboard/domain/contract/log';
import type { ProviderDeclarations } from '@switchboard/domain/contract/provider';
import type { PluginRegistry } from '../sources/plugins.js';
import { configOf, filePluginPaths, readSettingsText } from './config.js';
import type { Config } from './config.js';

const RELOAD_DEBOUNCE_MS = 300;

export interface ConfigServiceDeps {
  /** The folder holding settings.json. */
  configDir: string;
  providers: ProviderDeclarations;
  /** The source plugins: the set in force, and the sets a file names. */
  plugins: Pick<PluginRegistry, 'current' | 'resolve'>;
  /** The default repository each source's tickets record, which the file may not change. */
  recorded(): Readonly<Record<string, string>>;
  log(line: string, level?: LogLevel): void;
}

/**
 * The settings and playbooks in force, read from settings.json, which is read again when it changes (PRD R42), with the source plugins it names;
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

  /** Reads settings.json and puts the plugins it names in force. */
  static async open(deps: ConfigServiceDeps & { plugins: PluginRegistry }): Promise<ConfigService> {
    const read = readSettingsText(deps.configDir);

    await deps.plugins.use(filePluginPaths(read, deps.providers) ?? []);
    return new ConfigService(deps, configOf(read, deps.providers, undefined, deps.recorded(), deps.plugins.current));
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

      const next = configOf(read, this.deps.providers, this.config, this.deps.recorded(), resolved);

      // A rejected file keeps the settings in force, and with them their plugins (PRD R42).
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
