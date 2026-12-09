import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cliEnvironment, executableDirOnPath, executableFile, onPath } from '../exec.js';

describe('cliEnvironment', () => {
  it('leaves out VS Code and Electron variables', () => {
    expect(cliEnvironment({ PATH: 'p', ELECTRON_RUN_AS_NODE: '1', VSCODE_PID: '2', NODE_OPTIONS: '--x', CLAUDE_CONFIG_DIR: 'c' })).toEqual({ PATH: 'p', CLAUDE_CONFIG_DIR: 'c' });
  });
});

describe('executableDirOnPath', () => {
  it('leaves a bare name to PATH and puts an absolute path\'s directory first, keeping the spelling of PATH', () => {
    const bin = join(tmpdir(), 'nvm', 'bin');

    expect(executableDirOnPath('codex', { PATH: '/usr/bin' })).toEqual({});
    expect(executableDirOnPath(join(bin, 'codex'), { PATH: '/usr/bin' })).toEqual({ PATH: `${bin}${delimiter}/usr/bin` });
    expect(executableDirOnPath(join(bin, 'codex'), { Path: 'C:\\Windows' })).toEqual({ Path: `${bin}${delimiter}C:\\Windows` });
    expect(executableDirOnPath(join(bin, 'codex'), {})).toEqual({ PATH: bin });
  });

  it("reads the path by the platform's rules", () => {
    expect(executableDirOnPath('C:/Codex/bin/codex.exe', { Path: 'C:\\Windows' }, 'win32')).toEqual({ Path: 'C:/Codex/bin;C:\\Windows' });
    expect(executableDirOnPath('C:/Codex/bin/codex.exe', { PATH: '/usr/bin' }, 'linux')).toEqual({});
    expect(executableDirOnPath('/opt/codex/bin/codex', { PATH: '/usr/bin' }, 'linux')).toEqual({ PATH: '/opt/codex/bin:/usr/bin' });
  });
});

describe('executableFile', () => {
  it('runs claude.exe on Windows when the path names no extension', () => {
    expect(executableFile('claude', 'win32')).toBe('claude.exe');
    expect(executableFile('C:/x.y/claude', 'win32')).toBe('C:/x.y/claude.exe');
    expect(executableFile('C:/bin/claude.exe', 'win32')).toBe('C:/bin/claude.exe');
    expect(executableFile('claude', 'linux')).toBe('claude');
  });
});

describe('onPath', () => {
  it('finds a bare name on PATH, with a PATHEXT extension on Windows, and a path as given', async () => {
    const tempFolder = mkdtempSync(join(tmpdir(), 'switchboard-path-'));

    try {
      const bin = join(tempFolder, 'bin');
      const other = join(tempFolder, 'other');
      mkdirSync(bin);
      mkdirSync(join(other, 'codex'), { recursive: true });
      writeFileSync(join(bin, 'claude.CMD'), '');
      writeFileSync(join(bin, 'codex'), '');
      chmodSync(join(bin, 'codex'), 0o755);

      const env = { PATH: [other, bin].join(delimiter), PATHEXT: '.EXE;.CMD' };

      expect(await onPath('claude', env, 'win32')).toBe(true);
      expect(await onPath('claude', { PATH: bin, PATHEXT: '.EXE' }, 'win32')).toBe(false);
      expect(await onPath('codex', env, 'win32')).toBe(true);
      expect(await onPath(join(bin, 'codex'), {}, 'win32')).toBe(true);
      expect(await onPath(join(bin, 'claude'), {}, 'win32')).toBe(true);
      expect(await onPath(join(bin, 'claude'), { PATHEXT: '.EXE' }, 'win32')).toBe(false);
      // A folder with the command's name is not the command.
      expect(await onPath('codex', { PATH: other }, 'win32')).toBe(false);
    } finally {
      rmSync(tempFolder, { recursive: true, force: true });
    }
  });
});
