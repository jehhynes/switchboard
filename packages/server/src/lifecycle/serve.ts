import { logLine } from '@switchboard/core/log';
import { serverRecordPath, switchboardFolderOf } from '@switchboard/core/folders/paths';
import type { LogLevel } from '@switchboard/domain/contract/log';
import { PAUSED } from '../activity.js';
import { randomBytes } from 'node:crypto';
import { mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { EXTENSION_PORT, SERVER_NAME, PROTOCOL } from '@switchboard/shared/folders/serverRecord';
import type { ServerRecord } from '@switchboard/shared/folders/serverRecord';
import { listenExtension } from '../routes/extensionPort.js';
import type { ExtensionPort } from '../routes/extensionPort.js';
import type { ExtensionRouteHandler } from '../routes/extension.js';
import { findServer, readServerRecord } from './discover.js';
import { holdServerLock, releaseServerLock } from './serverLock.js';
import { clearHandover, ServerRestart, installedBuild, pendingHandover, RESTART_CHECK_MS, TAKEOVER_WAIT_MS, writeHandover } from './restart.js';
import type { Successor } from './restart.js';
import { listenHttp } from '../routes/http.js';
import { clearStopped, writeStopped } from './supervise.js';
import type { PageRoutes } from '../routes/http.js';
import type { RouteHandler } from '../routes/routeHandler.js';

/** What the server serves beyond its lifecycle: requests, the web page, and the sessions that keep it running. */
export interface ServerApp {
  /** The declared page and control-port routes with their handlers. */
  routes?: readonly RouteHandler[];
  /** A page's conversation stream closed, so its page key dies. */
  windowClosed?(key: string): void;
  /** Opens a page's conversation stream; null for a key no page holds. */
  conversation?(key: string, write: (frame: string) => void): { close(): void } | null;
  /** The web page's routes (architecture.md § Web page). */
  page?: PageRoutes;
  /** The web page's fixed port, `web.port` as the server started; 0 for none. */
  pagePort?(): number;
  /** The browser extension's routes, served on the extension port and the page's origin (architecture.md § Browser extension). */
  extensionRoutes?: readonly ExtensionRouteHandler[];
  /** Gives the app the way to end the remote page streams that a change of remote access no longer allows. */
  attachRemote?(changed: () => void): void;
  /** Gives the app the local web page's URL once it is served, which a needs-you system notification opens (PRD R65). */
  attachPageUrl?(url: () => Promise<string>): void;
  /** While true, the server does not exit for lack of clients (PRD R43). */
  busy(): boolean;
  /**
   * Stops the app admitting operations until `resume`, and names those still running, for the restart onto a new build (architecture.md § Server
   * lifecycle).
   */
  pause?(): { busy: readonly string[]; resume(): void };
  /** Stops the app, resolving once no operation uses its store and the store is closed. */
  close(): Promise<void> | void;
}

export interface ServeOptions {
  home: string;
  version: string;
  build: string;
  /** Recorded so a window can tell whether the server reads the config folder it expects. */
  configDir: string;
  /** Exit after this long with no connected client, for tests; without it the server runs until it is stopped. */
  idleMs?: number;
  /** The extension port; null serves none. Defaults to `EXTENSION_PORT`. */
  browserPort?: number | null;
  /** The web page's fixed port in place of the app's `web.port`; 0 serves the page only on the control port. */
  pagePort?: number;
  /** How long a server that lost the lock waits for the holder's record. */
  waitMs?: number;
  exit?: (code: number) => void;
  log?: (line: string, level?: LogLevel) => void;
  /** Built once this process holds the server lock, so a losing start never opens the store. */
  app?: () => Promise<ServerApp>;
  /** The pid of the server this one takes over from, whose lock it waits for (`--takeover`). */
  takeover?: number;
  /** Restarts onto the installed bundle when that is another build (architecture.md § Server lifecycle). */
  restart?: RestartOptions;
}

export interface RestartOptions {
  /** The installed bundle, `<home folder>/.switchboard/server.js`. */
  bundle: string;
  /** Starts the installed bundle as the successor and resolves once it is ready. */
  successor(): Promise<Successor | { error: string }>;
  checkMs?: number;
  takeoverWaitMs?: number;
}

export interface Served {
  record: ServerRecord;
  stop(reason: string): Promise<void>;
}

export type ServeResult = { served: Served } | { existing: ServerRecord } | { refused: string };

export const DEFAULT_WAIT_MS = 5000;
/** How long a stopping server waits for the requests it is answering before it closes the app. */
export const STOP_REQUESTS_MS = 5000;
/** How long a stopping server waits for its running operations before it stops without them; the next server settles what they left. */
export const STOP_WORK_MS = 30_000;

/** Write through a temporary file, so a reader never sees a partial record; only its user may read it, since it holds the server's token. */
function writeRecord(path: string, record: ServerRecord): void {
  // A new file only, since a mode applies only when a file is made: an old one left with a wider mode would keep it.
  const temporary = `${path}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`;

  writeFileSync(temporary, JSON.stringify(record, null, 2), { mode: 0o600, flag: 'wx' });
  renameSync(temporary, path);
}

async function waitForServer(home: string, waitMs: number, wanted: (found: ServerRecord) => boolean = () => true, ended: () => boolean = () => false): Promise<ServerRecord | null> {
  for (const deadline = Date.now() + waitMs; ; ) {
    const found = await findServer(home);

    if ((found !== null && wanted(found)) || Date.now() > deadline || ended()) {
      return found !== null && wanted(found) ? found : null;
    }

    await new Promise((done) => setTimeout(done, 100));
  }
}

/**
 * Serve the server for a Switchboard folder, or report the server already serving it. Only the holder of the server lock writes or removes
 * `server.json`, so concurrent starts leave one server. Runs until it is stopped, or with `idleMs` until that long passes with no connected client.
 */
export async function runServer(options: ServeOptions): Promise<ServeResult> {
  const { home, version, build, configDir } = options;
  const path = serverRecordPath(home);
  const exit = options.exit ?? ((code: number) => process.exit(code));
  const log = options.log ?? ((line: string, level: LogLevel = 'info') => process.stdout.write(logLine(new Date(), level, line)));
  const idleMs = options.idleMs;

  mkdirSync(switchboardFolderOf(home), { recursive: true });

  // A server restarting onto a new build hands over to its successor; a server that starts meanwhile waits for that one, since it could
  // take the lock first, and stops waiting once the handover names no running successor.
  const awaitSuccessor = async (): Promise<ServerRecord | null> => {
    for (const deadline = Date.now() + (options.restart?.takeoverWaitMs ?? TAKEOVER_WAIT_MS); options.takeover === undefined && Date.now() < deadline; ) {
      const handover = pendingHandover(home);

      if (handover === null) {
        return null;
      }

      const found = await findServer(home);

      if (found !== null && found.pid === handover.pid) {
        return found;
      }

      await new Promise((done) => setTimeout(done, 100));
    }

    return null;
  };

  const waited = await awaitSuccessor();

  if (waited !== null) {
    return { existing: waited };
  }

  let lock = await holdServerLock(home);

  // A start that checked before the old server named its successor can still take the lock that server releases; it gives the lock back to the successor.
  if (lock !== null && options.takeover === undefined && pendingHandover(home) !== null) {
    await releaseServerLock(lock);

    const successor = await awaitSuccessor();

    if (successor !== null) {
      return { existing: successor };
    }

    lock = await holdServerLock(home);
  }

  // A successor waits for the server it takes over from to let go of the lock, unless another server took it meanwhile.
  for (const deadline = Date.now() + (options.restart?.takeoverWaitMs ?? TAKEOVER_WAIT_MS); lock === null && options.takeover !== undefined; ) {
    const other = await findServer(home);

    if (other !== null && other.pid !== options.takeover) {
      return { existing: other };
    }

    if (Date.now() > deadline) {
      return { refused: `the server (pid ${options.takeover}) did not hand over the server lock within ${(options.restart?.takeoverWaitMs ?? TAKEOVER_WAIT_MS) / 1000} seconds` };
    }

    await new Promise((done) => setTimeout(done, 50));
    lock = await holdServerLock(home);
  }

  if (lock === null) {
    const existing = await waitForServer(home, options.waitMs ?? DEFAULT_WAIT_MS);

    return existing === null ? { refused: "another process holds the server's lock but does not answer. It usually clears when that process exits; if it repeats, the lines above say which server holds it" } : { existing };
  }

  const serverLock = lock;

  // Cleared as soon as this server holds the lock, so a start that fails from here on counts as a crash rather than the earlier deliberate stop.
  clearStopped(home);

  let stopping: Promise<void> | undefined;

  const app = options.app === undefined ? undefined : await options.app();
  const http = await listenHttp({
    identity: { server: SERVER_NAME, protocol: PROTOCOL, version, pid: process.pid },
    build,
    log,
    onShutdown: () => void stop('a client asked it to stop').then(() => exit(0)),
    onRestart: () => {
      const asked = restart?.request() ?? { refused: 'This server cannot restart itself.' };

      return 'refused' in asked ? { status: 409, body: { error: asked.refused } } : { status: 200, body: { build, ...asked } };
    },
    ...(app === undefined
      ? {}
      : {
          ...(app.routes === undefined ? {} : { routes: app.routes }),
          ...(app.extensionRoutes === undefined ? {} : { extensionRoutes: app.extensionRoutes }),
          ...(app.windowClosed === undefined ? {} : { windowClosed: (key: string) => app.windowClosed!(key) }),
          ...(app.conversation === undefined ? {} : { conversation: (key: string, write: (frame: string) => void) => app.conversation!(key, write) }),
          ...(app.page === undefined ? {} : { page: app.page }),
        }),
  });

  app?.attachRemote?.(() => http.remoteChanged());
  app?.attachPageUrl?.(() => http.pageUrl());

  const pagePort = options.pagePort ?? app?.pagePort?.() ?? 0;

  if (app?.page !== undefined && pagePort > 0) {
    // A taken port leaves the page on the control port, whose links then say so.
    void http.listenPage(pagePort).then((error) =>
      log(error === null ? `page: served on http://127.0.0.1:${pagePort}/page/` : `page: not served on 127.0.0.1:${pagePort}: ${error}; it is on the control port ${http.port}, which changes at each start`, error === null ? 'debug' : 'warn'),
    );
  }

  const extensionPort = options.browserPort === undefined ? EXTENSION_PORT : options.browserPort;
  let extension: ExtensionPort | null = null;

  if (app !== undefined && extensionPort !== null) {
    // A taken port, such as one held by a second server for another Switchboard folder, costs only the Chrome extension.
    extension = await listenExtension(extensionPort, app.extensionRoutes ?? []).catch((error: unknown) => {
      log(`server: extension port not served on 127.0.0.1:${extensionPort}: ${String(error)}`, 'warn');

      return null;
    });
  }

  const record: ServerRecord = {
    protocol: PROTOCOL,
    version,
    build,
    configDir,
    execPath: process.execPath,
    port: http.port,
    token: http.token,
    pid: process.pid,
    startedAt: new Date().toISOString(),
  };

  // Any record already here belongs to a server that died, since this process holds the lock.
  writeRecord(path, record);
  clearHandover(home, process.pid);

  /** Remove the record only while it is still this server's. */
  const unclaim = (): void => {
    if (readServerRecord(home)?.token === record.token) {
      rmSync(path, { force: true });
    }
  };

  process.on('exit', unclaim);

  const idle =
    idleMs === undefined
      ? undefined
      : setInterval(
          () => {
            const since = http.emptySince();

            if (since !== null && Date.now() - since >= idleMs && app?.busy() !== true) {
              void stop('no client connected').then(() => exit(0));
            }
          },
          Math.max(50, Math.min(60_000, Math.floor(idleMs / 4))),
        );

  idle?.unref();

  const restartOptions = options.restart;
  const restart =
    restartOptions === undefined
      ? null
      : new ServerRestart({
          build,
          installed: installedBuild(restartOptions.bundle),
          pause: () => {
            const paused = app?.pause?.() ?? { busy: [], resume: () => {} };

            return {
              busy: [...(stopping !== undefined ? ['the server is stopping'] : []), ...(http.inFlight() > 0 ? ['a request is being answered'] : []), ...paused.busy],
              resume: paused.resume,
            };
          },
          successor: () => restartOptions.successor(),
          handOver: async (started) => {
            try {
              writeHandover(home, started.pid);
            } catch (error) {
              started.cancel();
              return { error: `the handover could not be written: ${(error as Error).message}` };
            }

            http.hold(PAUSED);
            await stop('restarting onto the installed build', false);

            let exited = false;

            void started.exited.then(() => (exited = true));

            const successor = await waitForServer(home, restartOptions.takeoverWaitMs ?? TAKEOVER_WAIT_MS, (found) => found.token !== record.token, () => exited);

            // Another process can soon have the pid the handover names, so a start would wait for a successor that is gone.
            if (successor === null && exited) {
              clearHandover(home, started.pid);
              log(`server: the new server (pid ${started.pid}) exited before it took over; server.js start or its supervisor starts one`, 'warn');
              exit(0);
              return;
            }

            log(successor === null ? `server: no server took over within ${(restartOptions.takeoverWaitMs ?? TAKEOVER_WAIT_MS) / 1000} s of the restart; server.js start or its supervisor starts one` : `server: pid ${successor.pid} took over with build ${successor.build}`, successor === null ? 'warn' : 'debug');
            exit(0);
          },
          log,
        });
  const restartTimer = restart === null ? undefined : setInterval(() => void restart.check(), restartOptions?.checkMs ?? RESTART_CHECK_MS);

  restartTimer?.unref();

  /** `deliberate`: a stop the supervisor leaves stopped, which a restart onto a new build is not. */
  const stop = (reason: string, deliberate = true): Promise<void> => {
    stopping ??= (async () => {
      log(`server: stopping: ${reason}`, deliberate ? 'info' : 'debug');

      // Written while this server still holds the lock, so the supervisor never sees the lock free without it.
      if (deliberate) {
        try {
          writeStopped(home, reason);
        } catch (error) {
          log(`server: server-stopped.json could not be written: ${(error as Error).message}`, 'warn');
        }
      }

      clearInterval(idle);
      clearInterval(restartTimer);
      process.off('exit', unclaim);
      http.stopViews();
      // A request being answered still uses the app; later ones are refused, and the app closes once those finish or after 5 seconds.
      http.hold(`The server is stopping: ${reason}.`);

      for (const until = Date.now() + STOP_REQUESTS_MS; http.inFlight() > 0 && Date.now() < until; ) {
        await new Promise((done) => setTimeout(done, 20));
      }

      await extension?.close();
      // Closing the server ends the streams, whose close handlers still read the app's store, such as the pane's tabs of a page that closes; the
      // app closes after them.
      await http.close();
      await new Promise((done) => setImmediate(done));
      await app?.close();
      unclaim();
      await releaseServerLock(serverLock);
    })();

    return stopping;
  };

  log(`server: started on build ${build}, control port on 127.0.0.1:${http.port} as pid ${process.pid}`);

  return { served: { record, stop } };
}
