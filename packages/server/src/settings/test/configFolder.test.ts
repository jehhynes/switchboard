import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { serverConfigPath, writeServerConfig } from '@volant/core/folders/serverConfig';
import { volantFolderOf } from '@volant/core/folders/paths';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CONFIG_USAGE, loadConfigFolder, runConfig } from '../configFolder.js';
import type { ConfigCli, ConfigFolderDeps } from '../configFolder.js';

let home: string;
let deps: ConfigFolderDeps;

beforeEach(() => {
  home = resolve(mkdtempSync(join(tmpdir(), 'volant-config-folder-')));
  deps = { home };
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

const stored = (): unknown => JSON.parse(readFileSync(serverConfigPath(home), 'utf8'));

describe('loadConfigFolder', () => {
  it("imports the running server's folder without --config, so an upgrade keeps the folder the server runs on, and then reads config.json", () => {
    expect(loadConfigFolder(deps, null, { running: join(home, 'running') })).toEqual({ dir: resolve(home, 'running'), source: 'server', notices: [] });
    expect(stored()).toEqual({ configDir: resolve(home, 'running') });
    expect(loadConfigFolder(deps, null, { running: join(home, 'other') })).toEqual({ dir: resolve(home, 'running'), source: 'file', notices: [] });
  });

  it("imports --config before the running server's folder, and ignores a --config that differs from config.json, saying so", () => {
    expect(loadConfigFolder(deps, join(home, 'flag'), { running: join(home, 'running') })).toMatchObject({ dir: resolve(home, 'flag'), source: 'flag' });

    const ignored = loadConfigFolder(deps, join(home, 'other'));

    expect(ignored).toEqual({ dir: resolve(home, 'flag'), source: 'file', notices: [`--config=${join(home, 'other')} is ignored: ${serverConfigPath(home)} names ${resolve(home, 'flag')}; server.js config set configDir <folder> changes it.`] });
    expect(loadConfigFolder(deps, join(home, 'flag'))).toEqual({ dir: resolve(home, 'flag'), source: 'file', notices: [] });
  });

  it('falls back to the Volant Code folder when nothing names another', () => {
    expect(loadConfigFolder(deps, null)).toEqual({ dir: resolve(volantFolderOf(home)), source: 'default', notices: [] });
    expect(stored()).toEqual({ configDir: resolve(volantFolderOf(home)) });
  });

  it('imports without writing config.json when asked not to persist, as for a dry run', () => {
    expect(loadConfigFolder(deps, join(home, 'cfg'), { persist: false })).toEqual({ dir: resolve(home, 'cfg'), source: 'flag', notices: [] });
    expect(() => readFileSync(serverConfigPath(home))).toThrow();
  });

  it('refuses a config.json it cannot use rather than import over it or fall back to the Volant Code folder', () => {
    mkdirSync(volantFolderOf(home), { recursive: true });
    writeFileSync(serverConfigPath(home), '{"configDir": "cfg"}');

    expect(loadConfigFolder(deps, join(home, 'flag'))).toEqual({ error: `${serverConfigPath(home)} must name configDir, an absolute path; fix it, or run server.js config set configDir <folder>` });
    expect(readFileSync(serverConfigPath(home), 'utf8')).toBe('{"configDir": "cfg"}');
  });
});

describe('server.js config', () => {
  interface Fake {
    cli: ConfigCli;
    out: string[];
    err: string[];
    restarts: number;
  }

  const fake = (running: string | null, restartCode = 0): Fake => {
    const fakeState: Fake = {
      out: [],
      err: [],
      restarts: 0,
      cli: {
        ...deps,
        running: async () => running,
        restart: async () => (fakeState.restarts++, restartCode),
        out: (text) => fakeState.out.push(text),
        err: (text) => fakeState.err.push(text),
      },
    };

    return fakeState;
  };

  it('shows the folder and where it came from, prints it alone with get, and says when the running server reads another', async () => {
    writeServerConfig(home, join(home, 'cfg'));

    const shown = fake(resolve(home, 'old'));

    expect(await runConfig([], shown.cli)).toBe(0);
    expect(shown.out.join('')).toBe(`configDir: ${resolve(home, 'cfg')} (from config.json, ${serverConfigPath(home)})\nThe running server reads ${resolve(home, 'old')}; server.js restart moves it to ${resolve(home, 'cfg')}.\n`);

    rmSync(serverConfigPath(home));

    const imported = fake(resolve(home, 'old'));

    expect(await runConfig([], imported.cli)).toBe(0);
    expect(imported.out.join('')).toBe(`configDir: ${resolve(home, 'old')} (imported from the running server, ${serverConfigPath(home)})\n`);
    rmSync(serverConfigPath(home));

    const got = fake(null);

    expect(await runConfig(['get', 'configDir'], got.cli)).toBe(0);
    expect(got.out).toEqual([`${resolve(volantFolderOf(home))}\n`]);
  });

  it('sets an existing folder, with ~ as the Volant Code folder, and restarts a running server that reads another folder only', async () => {
    mkdirSync(join(home, 'cfg'));

    const idle = fake(null);

    expect(await runConfig(['set', 'configDir', '~/cfg'], idle.cli)).toBe(0);
    expect(stored()).toEqual({ configDir: resolve(home, 'cfg') });
    expect(idle.out.join('')).toBe(`The config folder is now ${resolve(home, 'cfg')}.\nThe server reads it when it starts.\n`);
    expect(idle.restarts).toBe(0);

    const same = fake(resolve(home, 'cfg'));

    expect(await runConfig(['set', 'configDir', join(home, 'cfg')], same.cli)).toBe(0);
    expect(same.restarts).toBe(0);

    const other = fake(resolve(home, 'old'), 4);

    expect(await runConfig(['set', 'configDir', join(home, 'cfg')], other.cli)).toBe(4);
    expect(other.restarts).toBe(1);
  });

  it('refuses usage errors and a relative, missing or non-folder path, leaving config.json as it was', async () => {
    mkdirSync(join(home, 'kept'));
    writeFileSync(join(home, 'file.txt'), '');
    await runConfig(['set', 'configDir', join(home, 'kept')], fake(null).cli);

    for (const rest of [['get'], ['get', 'other'], ['set', 'configDir'], ['set', 'configDir', ' '], ['set', 'other', home], ['set', 'configDir', home, 'extra'], ['maybe']]) {
      const { cli, err } = fake(null);

      expect(await runConfig(rest, cli)).toBe(1);
      expect(err).toEqual([CONFIG_USAGE]);
    }

    for (const [path, message] of [
      ['cfg', 'Refused: configDir must be an absolute path or start with ~: cfg.\n'],
      [join(home, 'missing'), `Refused: ${resolve(home, 'missing')} does not exist. Create it, with settings.json in it, first.\n`],
      [join(home, 'file.txt'), `Refused: ${resolve(home, 'file.txt')} is not a folder.\n`],
    ] as const) {
      const { cli, err, restarts } = fake(resolve(home, 'old'));

      expect(await runConfig(['set', 'configDir', path], cli)).toBe(1);
      expect(err).toEqual([message]);
      expect(restarts).toBe(0);
    }

    expect(stored()).toEqual({ configDir: resolve(home, 'kept') });
  });

  it('reports a config.json it cannot use, and set replaces it', async () => {
    mkdirSync(volantFolderOf(home), { recursive: true });
    writeFileSync(serverConfigPath(home), '{');

    const broken = fake(null);

    expect(await runConfig([], broken.cli)).toBe(3);
    expect(broken.err).toEqual([`${serverConfigPath(home)} is not valid JSON; fix it, or run server.js config set configDir <folder>.\n`]);

    expect(await runConfig(['set', 'configDir', home], fake(null).cli)).toBe(0);
    expect(stored()).toEqual({ configDir: home });
  });
});
