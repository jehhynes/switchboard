import { join, resolve, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { serverBundlePath, serverLogPath, serverRecordPath, resolveConfigDir, volantFolderOf } from '../paths.js';

describe('paths', () => {
  it('puts every server file in the Volant Code folder under the given home folder', () => {
    const home = join('C:', 'Users', 'someone');

    expect(volantFolderOf(home)).toBe(join(home, '.volant'));
    expect(serverRecordPath(home)).toBe(join(home, '.volant', 'server.json'));
    expect(serverLogPath(home)).toBe(join(home, '.volant', 'server.log'));
    expect(serverBundlePath(home)).toBe(join(home, '.volant', 'server.js'));
  });

  it('resolves the configDir setting: empty is the Volant Code folder, ~ is the osHome, and a relative path is refused', () => {
    const home = resolve('C:/Users/someone');
    const osHome = resolve('C:/Users/osHome');

    expect(resolveConfigDir('  ', home, osHome)).toEqual({ dir: volantFolderOf(home) });
    expect(resolveConfigDir('~/.claude/volant', home, osHome)).toEqual({ dir: resolve(osHome, '.claude', 'volant') });
    expect(resolveConfigDir(`~${sep}cfg`, home, osHome)).toEqual({ dir: resolve(osHome, 'cfg') });
    expect(resolveConfigDir('~', home, osHome)).toEqual({ dir: resolve(osHome) });
    expect(resolveConfigDir(resolve('D:/git/cfg/'), home, osHome)).toEqual({ dir: resolve('D:/git/cfg') });
    expect(resolveConfigDir('cfg', home, osHome)).toEqual({ error: 'switchboard.configDir must be an absolute path or start with ~: cfg' });
    expect(resolveConfigDir('~other/cfg', home, osHome)).toEqual({ error: 'switchboard.configDir must be an absolute path or start with ~: ~other/cfg' });
    expect(resolveConfigDir('cfg', home, osHome, 'configDir')).toEqual({ error: 'configDir must be an absolute path or start with ~: cfg' });
  });
});
