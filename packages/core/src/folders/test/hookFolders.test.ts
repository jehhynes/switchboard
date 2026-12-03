import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { serverRunning, lockAddress, scriptFolder, stoppedFolders } from '../hookFolders.js';

describe('scriptFolder', () => {
  it('reads the Switchboard folder of each script Switchboard installs, with either slash', () => {
    expect(scriptFolder('C:/Temp/sb-live-folder-a/.switchboard/codex-hook.mjs')).toBe('C:/Temp/sb-live-folder-a/.switchboard');
    expect(scriptFolder('C:\\Users\\me\\.switchboard\\hook.mjs')).toBe('C:/Users/me/.switchboard');
    expect(scriptFolder('/folder/me/.switchboard/contract.mjs')).toBe('/folder/me/.switchboard');
  });

  it('reads no folder from another script or a folder not named .switchboard', () => {
    expect(scriptFolder('C:/Users/me/.ground-control/hook.mjs')).toBeNull();
    expect(scriptFolder('C:/Users/me/.switchboard/server.js')).toBeNull();
    expect(scriptFolder('C:/Users/me/.switchboard/tools/hook.mjs')).toBeNull();
    expect(scriptFolder('C:/Users/me/my.switchboard/hook.mjs')).toBeNull();
  });
});

describe('lockAddress', () => {
  it('names one pipe per profile on Windows, whatever the case and slashes, and a socket in the Switchboard folder elsewhere', () => {
    expect(lockAddress('C:/Users/Me', 'win32')).toBe(lockAddress('c:\\users\\me', 'win32'));
    expect(lockAddress('C:/Users/me', 'win32')).toMatch(/^\\\\\.\\pipe\\switchboard-[0-9a-f]{16}$/);
    expect(lockAddress('C:/Users/me', 'win32')).not.toBe(lockAddress('C:/Users/you', 'win32'));
    expect(lockAddress('/folder/me', 'linux')).toBe(join('/folder/me', '.switchboard', 'server.sock'));
  });
});

describe('serverRunning', () => {
  let profile: string;

  beforeEach(() => {
    profile = mkdtempSync(join(tmpdir(), 'switchboard-hook-folder-'));
    mkdirSync(join(profile, '.switchboard'));
  });

  afterEach(() => {
    rmSync(profile, { recursive: true, force: true });
  });

  it("is true while a process holds the Switchboard folder's lock, as a starting server does before it writes server.json, and false after", async () => {
    const switchboardFolder = join(profile, '.switchboard').replaceAll('\\', '/');
    const lock = createServer((socket) => socket.destroy());

    expect(await serverRunning(switchboardFolder)).toBe(false);
    await new Promise<void>((done) => lock.listen(lockAddress(profile), done));
    expect(await serverRunning(switchboardFolder)).toBe(true);
    await new Promise((done) => lock.close(done));
    expect(await serverRunning(switchboardFolder)).toBe(false);
  });
});

describe('stoppedFolders', () => {
  const profile = 'C:/Users/me';

  it('runs the plan once to learn the folders, and returns those whose server does not run, checking each once', async () => {
    const asked: string[] = [];
    let plans = 0;
    const stopped = await stoppedFolders(
      (stale) => {
        plans++;
        // The plan's check keeps every folder while the folders are being learned.
        expect(['C:/a/.switchboard', 'C:/b/.switchboard', 'C:/a/.switchboard'].map(stale)).toEqual([false, false, false]);
      },
      async (switchboardFolder) => (asked.push(switchboardFolder), switchboardFolder === 'C:/b/.switchboard'),
      profile,
    );

    expect(plans).toBe(1);
    expect([...stopped]).toEqual(['C:/a/.switchboard']);
    expect(asked.sort()).toEqual(['C:/a/.switchboard', 'C:/b/.switchboard']);
  });

  it("never returns the profile's own folder, though its server is down", async () => {
    const own = process.platform === 'win32' ? 'c:\\users\\ME\\.switchboard' : `${profile}/.switchboard`;
    const stopped = await stoppedFolders((stale) => [own, 'C:/a/.switchboard'].map(stale), async () => false, profile);

    expect([...stopped]).toEqual(['C:/a/.switchboard']);
  });
});
