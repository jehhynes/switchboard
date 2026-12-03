import { mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer, request } from 'node:http';
import type { AddressInfo } from 'node:net';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { hubBundlePath, hubLogPath, hubRecordPath, switchboardFolderOf } from '@switchboard/core';
import { buildOf, runServer, vscodeSettingsPath } from '@switchboard/server';
import { describe, expect, it } from 'vitest';
import { main, home, useTestHome, writeBuildFolder, start, launch, record, recorded, until, stopAndWait, pageStreamStatus, pageCookie, get, hubLog } from './hubProcess.js';

useTestHome();

describe('hub entry point', () => {
  it('restarts onto another installed build once quiet, handing its record to the new hub, which pages reach again', async () => {
    // The installed bundle loads the built entry point, so changing the file changes the installed build.
    const bundle = hubBundlePath(home);
    const shim = `import(${JSON.stringify(pathToFileURL(main).href)});\n`;

    mkdirSync(switchboardFolderOf(home), { recursive: true });
    writeFileSync(bundle, shim);

    const first = launch(bundle, {}, ['--idle-ms=60000']);
    const before = await recorded();

    expect(before.build).toBe(buildOf(bundle));

    // A page's stream: it ends when the hub hands over, and a new one opens on the new record.
    const cookie = await pageCookie(before);
    let pageOpened = false;
    const pageEnded = new Promise<void>((done) => {
      const outbound = request({ host: '127.0.0.1', port: before.port, path: '/v1/conversation/events?page=1', headers: { Host: `127.0.0.1:${before.port}`, Cookie: cookie } }, (response) => {
        pageOpened = response.statusCode === 200;
        response.resume();
        response.on('close', () => done());
      });

      outbound.on('error', () => done());
      outbound.end();
    });

    try {
      await until(() => (pageOpened ? true : null));

      writeFileSync(bundle, `${shim}// another build\n`);

      const after = await until(() => {
        const found = record();

        return found !== null && found.token !== before.token ? found : null;
      }, 30_000);
      const old = await first.exited;

      expect(old.code).toBe(0);
      expect(after.build).toBe(buildOf(bundle));
      expect(after.build).not.toBe(before.build);
      expect(old.stdout).toContain(`info  hub: restarting from build ${before.build} onto build ${after.build} (it is installed)`);
      expect(old.stdout).toContain(`debug hub: pid ${after.pid} took over with build ${after.build}`);
      expect(readFileSync(hubLogPath(home), 'utf8')).toContain(`hub: started on build ${after.build}, control port on 127.0.0.1:${after.port} as pid ${after.pid}`);
      // The successor took the lock: a hub started meanwhile waited for it instead.
      expect(readFileSync(hubLogPath(home), 'utf8')).not.toContain('a second start found the hub already running');

      // The page's stream ended and a new one opens on the new record with the same sign-in; a page's ping names the new build.
      await pageEnded;
      expect(await pageStreamStatus(after, cookie)).toBe(200);
      expect(JSON.parse(await get(after.port, '/page/ping', { Host: `127.0.0.1:${after.port}`, Cookie: cookie }))).toEqual({ build: after.build, signedIn: true });
      expect(JSON.parse(await get(after.port, '/page/ping'))).toEqual({ build: after.build, signedIn: false });
    } finally {
      await stopAndWait();
    }
  }, 60_000);

  it('waits on hub.js install --wait through a restart the hub begins by itself, when no hub answers its restart request', async () => {
    // A fake for the old hub answers the command's lookup, then, as a hub that restarts onto the new bundle the moment it is copied, answers
    // nothing more: it drops a restart request unanswered and is gone once the bundle changes. The successor starts only once the command waits.
    const board = switchboardFolderOf(home);
    const bundle = hubBundlePath(home);
    const dist = join(home, 'build');

    mkdirSync(join(board, 'holder'), { recursive: true });
    writeFileSync(bundle, 'old build');
    writeBuildFolder(dist, `import(${JSON.stringify(pathToFileURL(main).href)});\n`);

    let posts = 0;
    let gone!: () => void;
    const stoodDown = new Promise<void>((done) => (gone = done));
    const fakeHub = createServer((req, res) => {
      if (req.method === 'POST') {
        posts += 1;
        req.socket.destroy();
        return;
      }

      res.end(JSON.stringify({ server: 'switchboard', protocol: 1, version: '0.0.0', pid: process.pid }));
    });

    await new Promise<void>((done) => fakeHub.listen(0, '127.0.0.1', done));
    writeFileSync(hubRecordPath(home), JSON.stringify({ protocol: 1, version: '0.0.0', build: 'old', configDir: board, execPath: process.execPath, port: (fakeHub.address() as AddressInfo).port, token: 't', pid: process.pid, startedAt: 'now' }));

    // Watched by size, as a hub watches its bundle: reading it every few milliseconds would hold it open when the install renames the new
    // bundle over it, which Windows refuses.
    const copied = setInterval(() => {
      if (statSync(bundle, { throwIfNoEntry: false })?.size !== 'old build'.length) {
        clearInterval(copied);
        rmSync(hubRecordPath(home));
        fakeHub.closeAllConnections();
        fakeHub.close(() => gone());
      }
    }, 5);

    const installing = launch(join(dist, 'hub.js'), {}, ['install', '--wait']);
    const waiting = new Promise<void>((done) => installing.child.stdout?.on('data', (chunk: string) => chunk.includes('waiting for that.') && done()));

    await stoodDown;
    expect(record()).toBeNull();
    expect(await Promise.race([waiting.then(() => 'waiting'), installing.exited.then(() => 'exited')])).toBe('waiting');

    const successor = await runServer({ home, version: 'test', build: buildOf(bundle), configDir: board, browserPort: null, pagePort: 0, log: () => undefined });

    try {
      const result = await installing.exited;

      expect(result.stderr).toBe('');
      expect(result.code).toBe(0);
      expect(posts).toBeLessThanOrEqual(1);
      // A reply would have printed what the restart waits for.
      expect(result.stdout).not.toContain('It waits until it is quiet');
      expect(result.stdout).toContain(`Restarted: pid ${process.pid}, build ${buildOf(bundle)}.\n`);
    } finally {
      clearInterval(copied);

      if ('served' in successor) {
        await successor.served.stop('test done');
      }
    }
  }, 30_000);

  it('restarts the hub on hub.js restart and waits for the new one, with exit codes for no hub and no installed bundle', async () => {
    const none = await start('restart').exited;

    expect(none.code).toBe(2);
    expect(none.stderr).toBe('The Switchboard hub is not running.\n');

    // A hub run from the built entry point, with nothing installed in its home, has no bundle to restart onto.
    start('--idle-ms=60000');

    const plain = await recorded();
    const refused = await start('restart').exited;

    expect(refused.code).toBe(3);
    expect(refused.stderr).toBe('Refused: No hub bundle is installed.\n');
    expect((await start('restart', 'now').exited).code).toBe(1);
    await stopAndWait();
    await until(() => (record() === null ? true : null));

    const bundle = hubBundlePath(home);

    writeFileSync(bundle, `import(${JSON.stringify(pathToFileURL(main).href)});\n`);
    launch(bundle, {}, ['--idle-ms=60000']);

    const before = await until(() => {
      const found = record();

      return found !== null && found.token !== plain.token ? found : null;
    });

    try {
      const restarted = await start('restart').exited;
      const after = record()!;

      expect(restarted.code, hubLog()).toBe(0);
      expect(after.token).not.toBe(before.token);
      expect(after.build).toBe(before.build);
      expect(restarted.stdout).toBe(`Restarting the hub (pid ${before.pid}, build ${before.build}) onto build ${before.build}.\nRestarted: pid ${after.pid}, build ${after.build}.\n`);
    } finally {
      await stopAndWait();
    }
    // Past the command's own 60-second wait, so a hub that does not restart fails with the hub log.
  }, 90_000);

  it("installs the builds a build folder carries on hub.js install, and refuses to run from another folder", async () => {
    const refused = await start('install').exited;

    expect(refused.code).toBe(1);
    expect(refused.stderr).toBe(`Run the hub.js of a Switchboard build folder, such as apps/server/dist/install; ${dirname(main)} carries no release manifest.\n`);
    expect(await start('install', '--now').exited).toMatchObject({ code: 1, stderr: 'Usage: <build folder>/hub.js install [--wait] [--home=<dir>]\n' });

    const dist = join(home, 'extension', 'dist');
    const holderBuild = '0123456789abcdef';

    writeBuildFolder(dist, `import(${JSON.stringify(pathToFileURL(main).href)});\n`, holderBuild);

    // A scratch VS Code setting under the test Switchboard folder, and a running hub on another folder: the install imports the running hub's folder, which
    // its restart onto the new build then reads, rather than the setting.
    const vscode = vscodeSettingsPath({ home: resolve(home), osHome: homedir(), platform: process.platform, env: process.env });

    mkdirSync(dirname(vscode), { recursive: true });
    writeFileSync(vscode, JSON.stringify({ 'switchboard.configDir': '~/cfg' }));

    const httpServer = createServer((_req, res) => res.end(JSON.stringify({ server: 'switchboard', protocol: 1, version: '0.0.0', pid: process.pid })));

    await new Promise<void>((done) => httpServer.listen(0, '127.0.0.1', done));
    mkdirSync(switchboardFolderOf(home), { recursive: true });
    writeFileSync(hubRecordPath(home), JSON.stringify({ protocol: 1, version: '0.0.0', build: 'old', configDir: resolve(home, 'running'), execPath: process.execPath, port: (httpServer.address() as AddressInfo).port, token: 't', pid: process.pid, startedAt: 'now' }));

    let installed: Awaited<ReturnType<typeof launch>['exited']>;

    try {
      installed = await launch(join(dist, 'hub.js'), {}, ['install']).exited;
    } finally {
      httpServer.close();
      rmSync(hubRecordPath(home));
    }

    expect(installed.stderr).toBe('');
    expect(installed.code).toBe(0);
    expect(installed.stdout).toBe(`Installed hub build ${buildOf(join(dist, 'hub.js'))} in ${hubBundlePath(home)}.\nConfig folder: ${resolve(home, 'running')}.\nThe running hub (pid ${process.pid}, build old) restarts onto it once it is quiet; hub.js restart waits for that.\n`);
    expect(JSON.parse(readFileSync(join(switchboardFolderOf(home), 'config.json'), 'utf8'))).toEqual({ configDir: resolve(home, 'running') });
    expect(readFileSync(hubBundlePath(home), 'utf8')).toBe(readFileSync(join(dist, 'hub.js'), 'utf8'));
    expect(JSON.parse(readFileSync(join(switchboardFolderOf(home), 'holder', 'current.json'), 'utf8'))).toEqual({ build: holderBuild });

    const again = await launch(join(dist, 'hub.js'), {}, ['install']).exited;

    expect(again.stdout).toBe(`Already installed: hub build ${buildOf(join(dist, 'hub.js'))} in ${hubBundlePath(home)}.\nConfig folder: ${resolve(home, 'running')}.\n`);
    // The installed copy is not a build folder.
    expect((await launch(hubBundlePath(home), {}, ['install']).exited).code).toBe(1);
  });

  it('waits on hub.js install --wait for the running hub to restart onto the installed build, and not when it already runs that build', async () => {
    const dist = join(home, 'build');
    const shim = `import(${JSON.stringify(pathToFileURL(main).href)});\n`;

    writeBuildFolder(dist, shim);

    const first = await launch(join(dist, 'hub.js'), {}, ['install', '--wait']).exited;

    // No hub runs, so there is nothing to wait for.
    expect(first).toMatchObject({ code: 0, stderr: '', stdout: `Installed hub build ${buildOf(join(dist, 'hub.js'))} in ${hubBundlePath(home)}.\nConfig folder: ${switchboardFolderOf(home)}.\n` });

    launch(hubBundlePath(home), {}, ['--idle-ms=60000']);

    const before = await recorded();

    try {
      const same = await launch(join(dist, 'hub.js'), {}, ['install', '--wait']).exited;

      expect(same).toMatchObject({ code: 0, stdout: `Already installed: hub build ${before.build} in ${hubBundlePath(home)}.\nConfig folder: ${switchboardFolderOf(home)}.\n` });
      expect(record()?.token).toBe(before.token);

      writeBuildFolder(dist, `${shim}// another build\n`);

      const next = buildOf(join(dist, 'hub.js'));
      const waited = await launch(join(dist, 'hub.js'), {}, ['install', '--wait']).exited;
      const after = record()!;

      expect(waited.code, hubLog()).toBe(0);
      expect(waited.stderr).toBe('');
      expect(after.token).not.toBe(before.token);
      expect(after.build).toBe(next);
      expect(waited.stdout).toMatch(new RegExp(`^Installed hub build ${next} in .*\\.\\nConfig folder: .*\\.\\nThe running hub \\(pid ${before.pid}, build ${before.build}\\) restarts onto it once it is quiet; waiting for that\\.\\n(It waits until it is quiet: .*\\.\\n)?Restarted: pid ${after.pid}, build ${next}\\.\\n$`));
    } finally {
      await stopAndWait();
    }
    // Past the command's own 60-second wait, so a hub that does not restart fails with the hub log.
  }, 90_000);
});
