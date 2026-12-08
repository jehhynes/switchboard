import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer as createHttpServer, request } from 'node:http';
import type { Server as HttpServer } from 'node:http';
import { createServer } from 'node:net';
import { serverRecordPath, switchboardFolderOf } from '@switchboard/core/folders/paths';
import { Store } from '@switchboard/core/db/store';
import { parseServerRecord } from '@switchboard/shared/folders/serverRecord';
import type { BoardTicket } from '@switchboard/shared/routes/extensionRoutes';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findServer } from '../discover.js';
import { buildOf } from '../../install/bundle.js';
import { call } from '../http.js';
import { handleRoute } from '../../routes/routeHandler.js';
import { controlRoute } from '../../routes/test/declared.js';
import { holdServerLock, releaseServerLock } from '../serverLock.js';
import { PageAccess } from '../../access/pageAccess.js';
import { handoverPath, writeHandover } from '../restart.js';
import { runServer } from '../serve.js';
import { readStopped } from '../supervise.js';
import type { ServerApp, ServeResult, ServeOptions, Served } from '../serve.js';
import { openStream, tempHome, until } from '../../test/helpers.js';
import { useServeHome, home, running, serve, served, recordOnDisk } from './serveFixtures.js';

useServeHome();

describe('runServer restart onto a new build', () => {
  const app = (quiet: () => string | null): ServerApp => ({
    busy: () => false,
    pause: () => {
      const busy = quiet();

      return { busy: busy === null ? [] : [busy], resume: () => {} };
    },
    close: () => {},
  });

  it('lets a successor wait for the lock of the server it takes over from, and take its record once that server stops', async () => {
    const first = served(await serve());
    // In one process both servers have this pid, which the successor takes for the server it replaces.
    const second = serve({ takeover: process.pid });

    await new Promise((done) => setTimeout(done, 300));
    expect(recordOnDisk()?.token).toBe(first.record.token);

    await first.stop('test');

    const taken = served(await second);

    expect(recordOnDisk()).toEqual(taken.record);
  });

  it('stands a successor down when another server took the lock, and refuses when the lock is not handed over in time', async () => {
    const first = served(await serve());

    expect(await serve({ takeover: 1 })).toEqual({ existing: first.record });

    mkdirSync(switchboardFolderOf(home), { recursive: true });
    await first.stop('test');

    const lock = await holdServerLock(home);

    try {
      expect(await serve({ takeover: 1, restart: { bundle: join(home, 'none.js'), successor: async () => ({ error: 'unused' }), takeoverWaitMs: 200 } })).toEqual({ refused: 'the server (pid 1) did not hand over the server lock within 0.2 seconds' });
    } finally {
      await releaseServerLock(lock!);
    }
  });

  it('ends the successor instead of handing over when the server was asked to stop while the successor loaded', async () => {
    const lines: string[] = [];
    const cancelled: string[] = [];
    const bundle = join(switchboardFolderOf(home), 'server.js');
    let server: Served | null = null;

    mkdirSync(switchboardFolderOf(home), { recursive: true });
    server = served(
      await serve({
        log: (line) => lines.push(line),
        browserPort: null,
        app: async () => app(() => null),
        restart: {
          bundle,
          checkMs: 20,
          successor: async () => {
            await server!.stop('a client asked it to stop');
            return { pid: process.pid, cancel: () => cancelled.push('cancel'), exited: new Promise<void>(() => {}) };
          },
        },
      }),
    );
    writeFileSync(bundle, 'the new build');
    await until(() => (cancelled.length > 0 ? true : null));

    expect(lines.filter((line) => line.startsWith('server: stopping') || line.startsWith('server: restart '))).toEqual(['server: stopping: a client asked it to stop', `server: restart onto build ${buildOf(bundle)} waits: the server is stopping`]);
  });

  it('makes a server started during a handover wait for the successor the handover names, rather than take the lock first', async () => {
    mkdirSync(switchboardFolderOf(home), { recursive: true });
    writeHandover(home, process.pid);

    // In one process the successor has this pid too.
    const window = serve({ browserPort: null });

    await new Promise((done) => setTimeout(done, 200));
    expect(recordOnDisk()).toBeNull();

    const successor = served(await serve({ takeover: 1, browserPort: null }));

    expect(await window).toEqual({ existing: successor.record });
    expect(existsSync(handoverPath(home))).toBe(false);
  });

  it('starts at once over a handover whose successor no longer runs', async () => {
    mkdirSync(switchboardFolderOf(home), { recursive: true });

    // A successor that died leaves a handover naming a pid that no longer runs, which a start ignores.
    writeFileSync(handoverPath(home), JSON.stringify({ pid: 2 ** 22 + 12345, at: Date.now() }));

    const started = Date.now();

    served(await serve({ browserPort: null }));
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('withdraws the handover when the successor exits before it takes over, though another process now has its pid', async () => {
    const bundle = join(switchboardFolderOf(home), 'server.js');
    const lines: string[] = [];
    const exit = vi.fn();
    let die: () => void = () => {};

    mkdirSync(switchboardFolderOf(home), { recursive: true });
    served(
      await serve({
        log: (line) => lines.push(line),
        exit,
        browserPort: null,
        app: async () => app(() => null),
        // The successor's pid is this test's, which runs on after the successor exits, as a process given a reused pid does.
        restart: { bundle, checkMs: 20, successor: async () => ({ pid: process.pid, cancel: () => {}, exited: new Promise<void>((done) => (die = done)) }) },
      }),
    );
    writeFileSync(bundle, 'the new build');
    await until(() => (recordOnDisk() === null && existsSync(handoverPath(home)) ? true : null));
    die();
    await until(() => (exit.mock.calls.length > 0 ? true : null));

    expect(exit).toHaveBeenCalledWith(0);
    expect(existsSync(handoverPath(home))).toBe(false);
    expect(lines).toContain(`server: the new server (pid ${process.pid}) exited before it took over; server.js start or its supervisor starts one`);

    const started = Date.now();

    served(await serve({ browserPort: null }));
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it('waits while a request is answered or the app is busy, then hands its lock, port and record to the successor and exits', async () => {
    const bundle = join(switchboardFolderOf(home), 'server.js');
    const lines: string[] = [];
    const exit = vi.fn();
    let busy: string | null = 'a session is starting';
    let release: (() => void) | null = null;
    let successor: Promise<ServeResult> | null = null;

    mkdirSync(switchboardFolderOf(home), { recursive: true });

    const old = served(
      await serve({
        log: (line) => lines.push(line),
        exit,
        browserPort: null,
        app: async () => ({ ...app(() => busy), routes: [handleRoute(controlRoute('/slow'), () => new Promise((done) => (release = () => done({ status: 200, body: {} }))))] }),
        restart: {
          bundle,
          checkMs: 20,
          successor: async () => {
            successor = serve({ build: 'b2', takeover: process.pid, browserPort: null, app: async () => app(() => null) });
            return { pid: process.pid, cancel: () => {}, exited: new Promise<void>(() => {}) };
          },
        },
      }),
    );

    writeFileSync(bundle, 'the new build');
    await until(() => (lines.some((line) => line.includes('waits: a session is starting')) ? true : null));

    const slow = call(old.record.port, 'POST', '/slow', old.record.token, 5000, {});

    // The request is being answered before the app stops being busy, or the server could hand over in between.
    await until(() => (release !== null ? true : null));
    busy = null;
    await until(() => (lines.some((line) => line.includes('waits: a request is being answered')) ? true : null));
    expect(successor).toBeNull();

    release!();
    expect((await slow)?.status).toBe(200);
    await until(() => (exit.mock.calls.length > 0 ? true : null));

    const taken = served(await successor!);

    expect(exit).toHaveBeenCalledWith(0);
    expect(recordOnDisk()).toEqual(taken.record);
    expect(taken.record.build).toBe('b2');
    expect(await call(old.record.port, 'GET', '/server', null, 300)).toBeNull();
    expect(lines.filter((line) => line.startsWith('server: restarting') || line.startsWith('server: pid') || line.startsWith('server: stopping'))).toEqual([
      `server: restarting from build b1 onto build ${buildOf(bundle)} (it is installed)`,
      'server: stopping: restarting onto the installed build',
      `server: pid ${process.pid} took over with build b2`,
    ]);
  });

  it('records no deliberate stop when it stops to hand over, so the supervisor waits for the successor', async () => {
    const bundle = join(switchboardFolderOf(home), 'server.js');
    const exit = vi.fn();

    mkdirSync(switchboardFolderOf(home), { recursive: true });
    served(await serve({ exit, browserPort: null, app: async () => app(() => null), restart: { bundle, checkMs: 20, successor: async () => ({ pid: process.pid, cancel: () => {}, exited: new Promise<void>(() => {}) }) } }));
    writeFileSync(bundle, 'the new build');
    // The old server has stopped and removed its record; the successor has not started yet.
    await until(() => (recordOnDisk() === null ? true : null));
    expect(readStopped(home)).toBeNull();

    served(await serve({ build: 'b2', takeover: process.pid, browserPort: null }));
    await until(() => (exit.mock.calls.length > 0 ? true : null));
    expect(readStopped(home)).toBeNull();
  });

  it('keeps running when the handover cannot be written', async () => {
    const bundle = join(switchboardFolderOf(home), 'server.js');
    const exit = vi.fn();
    const lines: string[] = [];
    const cancel = vi.fn();

    // A folder in the handover file's place, which the write cannot replace.
    mkdirSync(join(handoverPath(home), 'taken'), { recursive: true });
    served(
      await serve({
        exit,
        log: (line) => lines.push(line),
        browserPort: null,
        restart: { bundle, checkMs: 20, successor: async () => ({ pid: process.pid, cancel, exited: new Promise<void>(() => {}) }) },
      }),
    );
    writeFileSync(bundle, 'the new build');
    await until(() => (lines.some((line) => line.startsWith('server: restart failed')) ? true : null));
    expect(lines.find((line) => line.startsWith('server: restart failed'))).toMatch(/^server: restart failed: the handover could not be written: .+; this server keeps running$/);
    expect([exit.mock.calls.length, cancel.mock.calls.length]).toEqual([0, 1]);
    expect(lines.some((line) => line.startsWith('server: stopping'))).toBe(false);
  });
});
