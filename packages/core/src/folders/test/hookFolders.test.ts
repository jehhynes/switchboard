import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { serverRunning, lockAddress, scriptFolder, stoppedFolders } from '../hookFolders.js';

describe('scriptFolder', () => {
  it('reads the Volant Code folder of each script Volant Code installs, with either slash', () => {
    expect(scriptFolder('C:/Temp/vc-live-folder-a/.volant/hook.mjs')).toBe('C:/Temp/vc-live-folder-a/.volant');
    expect(scriptFolder('C:\\Users\\me\\.volant\\hook.mjs')).toBe('C:/Users/me/.volant');
    expect(scriptFolder('/folder/me/.volant/contract.mjs')).toBe('/folder/me/.volant');
  });

  it('reads no folder from another script or a folder not named .volant', () => {
    expect(scriptFolder('C:/Users/me/.ground-control/hook.mjs')).toBeNull();
    expect(scriptFolder('C:/Users/me/.volant/server.js')).toBeNull();
    expect(scriptFolder('C:/Users/me/.volant/tools/hook.mjs')).toBeNull();
    expect(scriptFolder('C:/Users/me/my.volant/hook.mjs')).toBeNull();
  });
});

describe('lockAddress', () => {
  it('names one pipe per profile on Windows, whatever the case and slashes, and a socket in the Volant Code folder elsewhere', () => {
    expect(lockAddress('C:/Users/Me', 'win32')).toBe(lockAddress('c:\\users\\me', 'win32'));
    expect(lockAddress('C:/Users/me', 'win32')).toMatch(/^\\\\\.\\pipe\\volant-[0-9a-f]{16}$/);
    expect(lockAddress('C:/Users/me', 'win32')).not.toBe(lockAddress('C:/Users/you', 'win32'));
    expect(lockAddress('/folder/me', 'linux')).toBe(join('/folder/me', '.volant', 'server.sock'));
  });
});

describe('serverRunning', () => {
  let profile: string;

  beforeEach(() => {
    profile = mkdtempSync(join(tmpdir(), 'volant-hook-folder-'));
    mkdirSync(join(profile, '.volant'));
  });

  afterEach(() => {
    rmSync(profile, { recursive: true, force: true });
  });

  it("is true while a process holds the Volant Code folder's lock, as a starting server does before it writes server.json, and false after", async () => {
    const volantFolder = join(profile, '.volant').replaceAll('\\', '/');
    const lock = createServer((socket) => socket.destroy());

    expect(await serverRunning(volantFolder)).toBe(false);
    await new Promise<void>((done) => lock.listen(lockAddress(profile), done));
    expect(await serverRunning(volantFolder)).toBe(true);
    await new Promise((done) => lock.close(done));
    expect(await serverRunning(volantFolder)).toBe(false);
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
        expect(['C:/a/.volant', 'C:/b/.volant', 'C:/a/.volant'].map(stale)).toEqual([false, false, false]);
      },
      async (volantFolder) => (asked.push(volantFolder), volantFolder === 'C:/b/.volant'),
      profile,
    );

    expect(plans).toBe(1);
    expect([...stopped]).toEqual(['C:/a/.volant']);
    expect(asked.sort()).toEqual(['C:/a/.volant', 'C:/b/.volant']);
  });

  it("never returns the profile's own folder, though its server is down", async () => {
    const own = process.platform === 'win32' ? 'c:\\users\\ME\\.volant' : `${profile}/.volant`;
    const stopped = await stoppedFolders((stale) => [own, 'C:/a/.volant'].map(stale), async () => false, profile);

    expect([...stopped]).toEqual(['C:/a/.volant']);
  });
});
