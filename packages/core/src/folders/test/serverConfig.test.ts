import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { serverConfigPath, readServerConfig, writeServerConfig } from '../serverConfig.js';

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'switchboard-server-config-'));
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

describe('config.json', () => {
  it('reads as no file until written, and writes the resolved folder, keeping other keys', () => {
    expect(serverConfigPath(home)).toBe(join(home, '.switchboard', 'config.json'));
    expect(readServerConfig(home)).toBeNull();

    writeServerConfig(home, join(home, 'cfg', '..', 'cfg2'));
    expect(readServerConfig(home)).toEqual({ dir: resolve(home, 'cfg2') });

    writeFileSync(serverConfigPath(home), JSON.stringify({ other: 1, configDir: join(home, 'a') }));
    writeServerConfig(home, join(home, 'b'));
    expect(JSON.parse(readFileSync(serverConfigPath(home), 'utf8'))).toEqual({ other: 1, configDir: resolve(home, 'b') });
  });

  it('reports a file that is not JSON, names no folder or names a relative one, rather than reading it as absent', () => {
    mkdirSync(join(home, '.switchboard'));

    for (const [text, error] of [
      ['{', 'is not valid JSON'],
      ['[]', 'must name configDir, an absolute path'],
      ['{"configDir": 3}', 'must name configDir, an absolute path'],
      ['{"configDir": "cfg"}', 'must name configDir, an absolute path'],
    ] as const) {
      writeFileSync(serverConfigPath(home), text);
      expect(readServerConfig(home)).toEqual({ error: `${serverConfigPath(home)} ${error}` });
    }

    // writeServerConfig replaces a file that cannot be used, which is how server.js config set repairs it.
    writeServerConfig(home, join(home, 'cfg'));
    expect(readServerConfig(home)).toEqual({ dir: resolve(home, 'cfg') });
  });
});
