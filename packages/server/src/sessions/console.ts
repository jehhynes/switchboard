import type { LogLevel } from '@switchboard/core';
import { CONSOLE_INPUT } from '@switchboard/core/sessionInputRoutes';
import type { ConsoleInput } from '@switchboard/core/sessionInputRoutes';
import { handleRoute } from '../routes/routeHandler.js';
import type { Refusal, ReplyTo, RouteHandler } from '../routes/routeHandler.js';
import type { Session, ProviderSessionView } from '@switchboard/core';
import { SESSION_RELAUNCHED } from './heldSessions.js';
import type { HeldViewHandlers } from './heldSessions.js';
import { outOfScope, refusal } from '../access/pageScopes.js';
import type { PageScope } from '../access/pageScopes.js';

/** How often open consoles are checked against their page's scope, so one whose page moved on, or whose session was replaced, ends. */
export const CONSOLE_CHECK_MS = 1_000;
/** How many `console-input` answers are kept by page key and `opId`, so a repeated one is never typed twice. */
const ANSWERS_KEPT = 200;

export interface PageConsoleDeps {
  isPage(key: string): boolean;
  scope(key: string): PageScope | null;
  session(id: string): Session | null;
  /** The session as its provider shows it, which says why it has no console. */
  providerView(session: Session): ProviderSessionView;
  view(session: string, handlers: HeldViewHandlers): Promise<{ close(): void }>;
  reserve(sessionId: string, launch: string | null): Promise<{ release(): void } | { refused: string }>;
  /** Types the operator's keys into the held session as keys typed in a terminal. */
  write(session: string, data: string): Promise<unknown>;
  size(session: string, cols: number, rows: number): Promise<unknown>;
  log(line: string, level?: LogLevel): void;
}

/** Writes one SSE event to a console stream; false once the stream has more queued than `CONSOLE_QUEUE_BYTES` (`page.ts`). */
export type ConsoleSend = (event: string, data: unknown) => boolean;

/**
 * The web page's console (architecture.md § Web page): a page's view of the held session it shows, current or earlier, streamed from the terminal
 * holder without attaching, so it never changes the session's size, and the keys the operator types in it, written through the holder's `write`
 * with the checks of the page's prompt keys. Only a console that types resizes the session, to its own size.
 */
export class PageConsole {
  readonly #open = new Set<{ key: string; sessionId: string; scopeGen: number; launch: string | null; close(): void }>();
  readonly #answers = new Map<string, Promise<ReplyTo<typeof CONSOLE_INPUT>>>();
  readonly #queues = new Map<string, Promise<unknown>>();
  readonly #timer: NodeJS.Timeout;

  constructor(private readonly deps: PageConsoleDeps) {
    this.#timer = setInterval(() => this.check(), CONSOLE_CHECK_MS);
    this.#timer.unref();
  }

  /**
   * Opens a page's console on the session it shows, current or earlier: `size`, `data`, `replayed`, `exited` and `closed` events, or one
   * `unavailable` event with why and the end; a refusal, with no stream, for a key that is not a page's or a session it does not show.
   */
  open(key: string, sessionId: string, send: ConsoleSend, end: () => void): { close(): void } | { status: number; error: string } {
    const known = this.deps.isPage(key);
    const scope = known ? this.deps.scope(key) : null;

    if (scope === null || scope.sessionId !== sessionId) {
      return { status: 403, error: outOfScope(known, scope).body.error };
    }

    const session = this.deps.session(sessionId);
    const view = session === null ? null : this.deps.providerView(session);
    const why = view === null ? 'The session is gone.' : view.noConsole;
    let viewer: { close(): void } | null = null;
    let closed = false;
    const entry = {
      key,
      sessionId,
      scopeGen: scope.scopeGen,
      launch: session?.launchId ?? null,
      close: (): void => {
        if (closed) {
          return;
        }

        closed = true;
        this.#open.delete(entry);
        viewer?.close();
        end();
      },
    };
    const deliver = (event: string, data: unknown): void => {
      // Nothing more reaches a page that moved to another conversation, or once its session was resumed under another launch.
      if (!closed && !this.#current(entry)) {
        entry.close();
        return;
      }

      if (!closed && !send(event, data)) {
        this.deps.log(`session ${sessionId}: the page's console fell behind its output and was closed`);
        entry.close();
      }
    };

    if (why !== null) {
      send('unavailable', { reason: why });
      end();
      return { close: () => undefined };
    }

    this.#open.add(entry);
    deliver('terminal', { lightColors: view?.console?.lightColors ?? { text: {}, background: {} } });

    if (closed) return entry;
    this.deps
      .view(sessionId, {
        onSize: (cols, rows) => deliver('size', { cols, rows }),
        onData: (data) => deliver('data', { data }),
        onReplayed: () => deliver('replayed', {}),
        onExit: (exitCode) => deliver('exited', { exitCode }),
        onClose: (error) => {
          deliver('closed', { error });
          entry.close();
        },
      })
      .then(
        (opened) => {
          if (closed) {
            opened.close();
          } else {
            viewer = opened;
          }
        },
        (error: Error) => {
          deliver('unavailable', { reason: error.message });
          entry.close();
        },
      );

    return entry;
  }

  /** Ends each console whose page closed, moved to another conversation, or whose session is another or runs under another launch now. */
  check(): void {
    for (const entry of [...this.#open]) {
      if (!this.#current(entry)) {
        entry.close();
      }
    }
  }

  /** Whether a console's page still shows its session under the scope generation and launch it opened on, so a page that moved away and back gets a new one. */
  #current(entry: { key: string; sessionId: string; scopeGen: number; launch: string | null }): boolean {
    const scope = this.deps.isPage(entry.key) ? this.deps.scope(entry.key) : null;

    return scope?.sessionId === entry.sessionId && scope.scopeGen === entry.scopeGen && (this.deps.session(entry.sessionId)?.launchId ?? null) === entry.launch;
  }

  /** The number of open consoles, for tests. */
  get size(): number {
    return this.#open.size;
  }

  close(): void {
    clearInterval(this.#timer);

    for (const entry of [...this.#open]) {
      entry.close();
    }
  }

  /**
   * `console-input` (`CONSOLE_INPUT`) types the keys of the page's console into the session it shows, current or earlier,
   * under the launch the page showed and the session's input reservation, as `prompt-key` does, and
   * with `cols` and `rows` first resizes the session to the console that types; `data` may be empty to resize alone. Refused as `history` is,
   * and with 409 for another launch or an ended session. A repeated `opId` answers the first result; one page's keys are typed in order.
   */
  input(pageKey: string, { scopeGen, opId, sessionId, launch, data, cols, rows }: ConsoleInput): Promise<ReplyTo<typeof CONSOLE_INPUT>> {
    const done = this.#answers.get(`${pageKey} ${opId}`);

    if (done !== undefined) {
      return done;
    }

    const queued = this.#queues.get(pageKey) ?? Promise.resolve();
    const answer = queued.then(() => this.#type(pageKey, scopeGen, sessionId, launch, data, cols !== undefined && rows !== undefined ? { cols, rows } : null));
    const settled = answer.then(
      () => undefined,
      () => undefined,
    );

    this.#queues.set(pageKey, settled);
    void settled.then(() => {
      if (this.#queues.get(pageKey) === settled) {
        this.#queues.delete(pageKey);
      }
    });
    this.#answers.set(`${pageKey} ${opId}`, answer);

    for (const old of [...this.#answers.keys()].slice(0, -ANSWERS_KEPT)) {
      this.#answers.delete(old);
    }

    return answer;
  }

  /**
   * Why the keys cannot go to the session now: the page's scope, the session and the launch the page showed; null when they can. An earlier
   * session the page shows takes them, so an older held session still in a turn or at a prompt is answered from the page.
   */
  #refused(pageKey: string, scopeGen: number, sessionId: string, launch: string | null): Refusal | null {
    const refused = refusal({ known: this.deps.isPage(pageKey), scope: this.deps.isPage(pageKey) ? this.deps.scope(pageKey) : null }, scopeGen, sessionId, true);

    if (refused !== null) {
      return refused;
    }

    const session = this.deps.session(sessionId);
    const why = session === null ? 'The session is gone.' : this.deps.providerView(session).noConsole;

    if (why !== null) {
      return { status: 409, body: { error: why } };
    }

    return (session!.launchId ?? null) !== launch ? { status: 409, body: { error: SESSION_RELAUNCHED } } : null;
  }

  async #type(pageKey: string, scopeGen: number, sessionId: string, launch: string | null, data: string, size: { cols: number; rows: number } | null): Promise<ReplyTo<typeof CONSOLE_INPUT>> {
    const before = this.#refused(pageKey, scopeGen, sessionId, launch);

    if (before !== null) {
      return before;
    }

    const reservation = await this.deps.reserve(sessionId, launch);

    if ('refused' in reservation) {
      return { status: 409, body: { error: reservation.refused } };
    }

    try {
      // The page may have moved to another conversation while the reservation waited, or while the session was resized.
      const reserved = this.#refused(pageKey, scopeGen, sessionId, launch);

      if (reserved !== null) {
        return reserved;
      }

      if (size !== null) {
        await this.deps.size(sessionId, size.cols, size.rows);
      }

      const sized = size === null || data === '' ? null : this.#refused(pageKey, scopeGen, sessionId, launch);

      if (sized !== null) {
        return sized;
      }

      if (data !== '') {
        await this.deps.write(sessionId, data);
      }

      return { status: 200, body: { done: true } };
    } catch (error) {
      return { status: 409, body: { error: `The keys were not typed: ${(error as Error).message}` } };
    } finally {
      reservation.release();
    }
  }
}

/** The page console's keys and size, typed into the session it shows (`console-input`). */
export function consoleRoute(console: Pick<PageConsole, 'input'>): RouteHandler {
  return handleRoute(CONSOLE_INPUT, async (input, { key }) => console.input(key, input));
}
