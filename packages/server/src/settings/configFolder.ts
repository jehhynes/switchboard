import { statSync } from 'node:fs';
import { resolve } from 'node:path';
import { serverConfigPath, readServerConfig, writeServerConfig } from '@volant/core/folders/serverConfig';
import { resolveConfigDir, volantFolderOf } from '@volant/core/folders/paths';

export interface ConfigFolderDeps {
  /** The directory holding `.volant`, resolved. */
  home: string;
}

/** Where a config folder came from: config.json, the `--config` flag, the running server, or the default. */
export type ConfigSource = 'file' | 'flag' | 'server' | 'default';

export type LoadedConfigFolder = { dir: string; source: ConfigSource; notices: string[] } | { error: string };

/**
 * The config folder the server uses. config.json wins, so a `--config` that differs is ignored with a notice; a
 * config.json that cannot be used is an error, so the server never falls back to a folder without the operator's playbooks. Without config.json the
 * folder is imported once, from `--config`, the running server's folder (which a login entry or an earlier start chose), else the Volant Code folder,
 * and written to config.json unless \`persist\` is false, as for a dry run.
 */
export function loadConfigFolder(deps: ConfigFolderDeps, flag: string | null, options: { persist?: boolean; running?: string | null } = {}): LoadedConfigFolder {
  const persist = options.persist ?? true;
  const file = readServerConfig(deps.home);
  const notices: string[] = [];

  if (file !== null && 'error' in file) {
    return { error: `${file.error}; fix it, or run server.js config set configDir <folder>` };
  }

  if (file !== null) {
    if (flag && resolve(flag) !== file.dir) {
      notices.push(`--config=${flag} is ignored: ${serverConfigPath(deps.home)} names ${file.dir}; server.js config set configDir <folder> changes it.`);
    }

    return { dir: file.dir, source: 'file', notices };
  }

  const found: { dir: string; source: ConfigSource } = flag
    ? { dir: resolve(flag), source: 'flag' }
    : options.running
      ? { dir: resolve(options.running), source: 'server' }
      : { dir: resolve(volantFolderOf(deps.home)), source: 'default' };

  try {
    if (persist) {
      writeServerConfig(deps.home, found.dir);
    }
  } catch (error) {
    notices.push(`${serverConfigPath(deps.home)} could not be written, so the config folder is imported again at the next start: ${String(error)}`);
  }

  return { ...found, notices };
}

const SOURCES: Record<ConfigSource, string> = {
  file: 'from config.json',
  flag: 'imported from --config',
  server: 'imported from the running server',
  default: 'the Volant Code folder, since nothing named another',
};

export const CONFIG_USAGE = 'Usage: server.js config [get configDir | set configDir <folder>]\n';

export interface ConfigCli extends ConfigFolderDeps {
  /** The running server's config folder, or null when none answers. */
  running(): Promise<string | null>;
  /** `server.js restart`: restarts the running server, so it reads config.json again, and answers its exit code. */
  restart(): Promise<number>;
  out(text: string): void;
  err(text: string): void;
}

/**
 * `server.js config`: shows the config folder, prints it alone with `get configDir`, or sets it with `set configDir <folder>` and restarts a running
 * server that reads another folder. Exit codes: 0 done, 1 usage or refused, 3 config.json could not be used or
 * written, or as `server.js restart`.
 */
export async function runConfig(rest: readonly string[], cli: ConfigCli): Promise<number> {
  const [verb, key, value, ...extra] = rest;
  const known = verb === undefined || (verb === 'get' && key === 'configDir' && value === undefined) || (verb === 'set' && key === 'configDir' && value !== undefined && value.trim() !== '' && extra.length === 0);

  if (!known) {
    cli.err(CONFIG_USAGE);
    return 1;
  }

  if (verb === 'set') {
    const resolved = resolveConfigDir(value!, cli.home, cli.home);

    if ('error' in resolved) {
      cli.err(`Refused: ${resolved.error}.\n`);
      return 1;
    }

    let folder: boolean;

    try {
      folder = statSync(resolved.dir).isDirectory();
    } catch {
      cli.err(`Refused: ${resolved.dir} does not exist. Create it, with settings.json in it, first.\n`);
      return 1;
    }

    if (!folder) {
      cli.err(`Refused: ${resolved.dir} is not a folder.\n`);
      return 1;
    }

    try {
      writeServerConfig(cli.home, resolved.dir);
    } catch (error) {
      cli.err(`${serverConfigPath(cli.home)} could not be written: ${String(error)}\n`);
      return 3;
    }

    cli.out(`The config folder is now ${resolved.dir}.\n`);

    const running = await cli.running();

    if (running === null) {
      cli.out('The server reads it when it starts.\n');
      return 0;
    }

    if (running === resolved.dir) {
      return 0;
    }

    return cli.restart();
  }

  const running = await cli.running();
  const loaded = loadConfigFolder(cli, null, { running });

  if ('error' in loaded) {
    cli.err(`${loaded.error}.\n`);
    return 3;
  }

  for (const notice of loaded.notices) {
    cli.err(`${notice}\n`);
  }

  if (verb === 'get') {
    cli.out(`${loaded.dir}\n`);
    return 0;
  }

  cli.out(`configDir: ${loaded.dir} (${SOURCES[loaded.source]}, ${serverConfigPath(cli.home)})\n`);

  if (running !== null && running !== loaded.dir) {
    cli.out(`The running server reads ${running}; server.js restart moves it to ${loaded.dir}.\n`);
  }

  return 0;
}
