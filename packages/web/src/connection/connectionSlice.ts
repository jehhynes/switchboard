// The connection slice (architecture.md § Web page, State and Connection): the page's connection to the server, which owns the stream
// (connection.ts), and what others read of it: its state as the page draws it, the page key the stream's `hello` gave, whether commands can
// go now, and whether the page is this computer's. Only this module writes it, after each change the connection reports.
import { Connection } from './connection.js';
import type { ConnectionDeps, ConnectionState } from './connection.js';
import { dotView } from './connectionView.js';
import type { ConnectionView, DotView } from './connectionView.js';
import type { Store } from '../shell/store.js';

interface PageConnection {
  /** The connection's state, its times and whether the server runs another build, as of its last change. */
  readonly view: ConnectionView;
  /** Whether commands can go: from each `hello`, and while the connection is live or lost only within its grace period. */
  readonly connected: boolean;
  /** The page key the server gave in `hello`, which every command names; null before the first. */
  readonly key: string | null;
}

export interface ConnectionSliceDeps extends Omit<ConnectionDeps, 'changed'> {
  /** Whether the page is this computer's, which may pair devices and open VS Code. */
  readonly local: boolean;
  /** Reloads the page, for Update ready and an installed app with no browser reload. */
  reload(): void;
}

const viewOf = (connection: Connection): ConnectionView => ({ state: connection.state, since: connection.since, lastLiveAt: connection.lastLiveAt, nextAt: connection.nextAt, update: connection.update });

/** Adds the connection slice to the store and gives the connection's selectors and operations. */
export function connectionSlice(store: Store, deps: ConnectionSliceDeps) {
  const connection: Connection = new Connection({
    ...deps,
    changed: () => {
      // Commands may go through the grace period, so the composer stays as it was until the page is offline.
      slice.set({ ...slice.get(), view: viewOf(connection), connected: connection.usable });
    },
  });
  const slice = store.own<'connection', PageConnection>('connection', { view: viewOf(connection), connected: false, key: null });

  return {
    // ---- Selectors ----
    state: (): ConnectionState => slice.get().view.state,
    /** The connection as the page draws it. */
    view: (): ConnectionView => slice.get().view,
    /** The connection's dot beside the list's title and in the conversation's head; none before the page first connected. */
    dot: (): DotView | null => dotView(slice.get().view, deps.now()),
    connected: (): boolean => slice.get().connected,
    key: (): string | null => slice.get().key,
    local: (): boolean => deps.local,
    /** Runs `listener` after each change of the connection, its page key or whether commands can go. */
    subscribe: (listener: () => void): (() => void) => slice.subscribe(() => listener()),

    // ---- Operations ----
    /** The stream's `hello` came: its page key, when it names one, and commands can go. */
    hello: (key: string | undefined): void => slice.set({ ...slice.get(), key: key ?? slice.get().key, connected: true }),
    /** A command answered 401: the sign-in may have gone with the stream still open, so the connection asks the server. */
    check: (): void => connection.check(),
    start: (): void => connection.start(),
    /** Tries at once, as Retry and Try now ask. */
    retryNow: (): void => connection.retryNow(),
    /** Checks the stream at once, for a page brought back to the front, online again or out of the back-forward cache. */
    wake: (): void => connection.wake(),
    /** Resolves true once the connection is live within `ms`, false otherwise. */
    whenLive: (ms: number): Promise<boolean> => connection.whenLive(ms),
    /** Reloads the page, for Update ready's Reload and the More menu's on an installed app. */
    reload: (): void => deps.reload(),
    close: (): void => connection.close(),
  };
}

export type ConnectionSlice = ReturnType<typeof connectionSlice>;
