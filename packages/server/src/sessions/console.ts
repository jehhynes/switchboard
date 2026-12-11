import type { LogLevel } from '@volant/domain/contract/log';
import type { Reservation } from '@volant/domain/contract/conversation';
import type { Session } from '@volant/domain/model';
import type { ProviderSessionView } from '@volant/domain/contract/provider';
import { SUPERSEDED } from '@volant/domain/providers/sessionWrites';
import { noConsoleOf } from '@volant/domain/providers/provider';
import { CONSOLE_INPUT } from '@volant/shared/routes/sessionInputRoutes';
import type { ConsoleInput } from '@volant/shared/routes/sessionInputRoutes';
import { handleWorkItemRoute } from '../routes/routeHandler.js';
import type { Refusal, ReplyTo, RouteHandler } from '../routes/routeHandler.js';
import { SESSION_RELAUNCHED } from './heldSessions.js';
import type { HeldViewHandlers } from './heldSessions.js';
import type { PageScope, WorkItemScope } from '../access/pageScopes.js';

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
  /** The session's input reservation, which holds its lane in the order asked. */
  reserve(sessionId: string, launch: string | null): Promise<Reservation>;
  /** Types the operator's keys into the held session as keys typed in a terminal. */
  write(session: string, data: string): Promise<unknown>;
  size(session: string, cols: number, rows: number): Promise<unknown>;
  log(line: string, level?: LogLevel): void;
}

/** Writes one SSE event to a console stream; false once the stream has more queued than `CONSOLE_QUEUE_BYTES` (`page.ts`). */
export type ConsoleSend = (event: string, data: unknown) => boolean;

/**
 * The web page's console: a page's view of the held session it shows, current or earlier, streamed from the terminal
 * holder without attaching, so it never changes the session's size, and the keys the operator types in it, written through the holder's `write`
 * with the checks of the page's prompt keys. Only a console that types resizes the session, to its own size.
 */
export class PageConsole {
  readonly #open = new Set<{ key: string; sessionId: string; scopeGen: number; launch: string | null; close(): void }>();
  readonly #answers = new Map<string, Promise<ReplyTo<typeof CONSOLE_INPUT>>>();
  readonly #timer: NodeJS.Timeout;

  constructor(private readonly deps: PageConsoleDeps) {
    this.#timer = setInterval(() => this.check(), CONSOLE_CHECK_MS);
    this.#timer.unref();
  }

  /**
   * Opens a page's console on the session it shows, current or earlier: `size`, `data`, `replayed`, `exited` and `closed` events, or one
   * `unavailable` event with why and the end. The router checked that the page shows the session.
   */
  open(scope: WorkItemScope & { sessionId: string }, send: ConsoleSend, end: () => void): { close(): void } {
    const { key, sessionId } = scope;
    const session = this.deps.session(sessionId);
    const view = session === null ? null : this.deps.providerView(session);
    const why = view === null ? 'The session is gone.' : noConsoleOf(view);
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

  /** A repeated `console-input`'s first answer, by its page key and `opId`, so its keys are never typed twice. */
  answered(key: string, opId: string): Promise<ReplyTo<typeof CONSOLE_INPUT>> | undefined {
    return this.#answers.get(`${key} ${opId}`);
  }

  /**
   * `console-input` (`CONSOLE_INPUT`) types the keys of the page's console into the session it shows, current or earlier,
   * under the launch the page showed and the session's input reservation, as `prompt-key` does, and
   * with `cols` and `rows` first resizes the session to the console that types; `data` may be empty to resize alone. Refused with
   * 409 for another launch or an ended session, and checked against the page's scope again once it holds the session's lane. Keys are typed once per `opId`; keys are typed in the order they came, as
   * each takes the session's lane when it comes.
   */
  input(scope: WorkItemScope, { opId, sessionId, launch, data, cols, rows }: ConsoleInput): Promise<ReplyTo<typeof CONSOLE_INPUT>> {
    return this.#keep(scope.key, opId, this.#type(scope, sessionId, launch, data, cols !== undefined && rows !== undefined ? { cols, rows } : null));
  }

  /** Keeps the router's refusal of a `console-input`'s scope as the answer to its page key's `opId`. */
  remember(key: string, opId: string, reply: ReplyTo<typeof CONSOLE_INPUT>): ReplyTo<typeof CONSOLE_INPUT> {
    void this.#keep(key, opId, Promise.resolve(reply));
    return reply;
  }

  #keep(key: string, opId: string, answer: Promise<ReplyTo<typeof CONSOLE_INPUT>>): Promise<ReplyTo<typeof CONSOLE_INPUT>> {
    this.#answers.set(`${key} ${opId}`, answer);

    for (const old of [...this.#answers.keys()].slice(0, -ANSWERS_KEPT)) {
      this.#answers.delete(old);
    }

    return answer;
  }

  /**
   * Why the keys cannot go to the session now: the session and the launch the page showed; null when they can. An earlier session the page
   * shows takes them, so an older held session still in a turn or at a prompt is answered from the page.
   */
  #refused(sessionId: string, launch: string | null): Refusal | null {
    const session = this.deps.session(sessionId);
    const why = session === null ? 'The session is gone.' : noConsoleOf(this.deps.providerView(session));

    if (why !== null) {
      return { status: 409, body: { error: why } };
    }

    return (session!.launchId ?? null) !== launch ? { status: 409, body: { error: SESSION_RELAUNCHED } } : null;
  }

  async #type(scope: WorkItemScope, sessionId: string, launch: string | null, data: string, size: { cols: number; rows: number } | null): Promise<ReplyTo<typeof CONSOLE_INPUT>> {
    const before = this.#refused(sessionId, launch);

    if (before !== null) {
      return before;
    }

    const reservation = await this.deps.reserve(sessionId, launch);

    if ('refused' in reservation) {
      return { status: 409, body: { error: reservation.refused } };
    }

    // The page may have moved to another conversation while the reservation waited, or while the session was resized; a Stop may have taken the
    // session's lane.
    const refused = (): Refusal | null => (reservation.current() ? (scope.recheck() ?? this.#refused(sessionId, launch)) : { status: 409, body: { error: SUPERSEDED } });

    try {
      const reserved = refused();

      if (reserved !== null) {
        return reserved;
      }

      if (size !== null) {
        await this.deps.size(sessionId, size.cols, size.rows);
      }

      const sized = size === null || data === '' ? null : refused();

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
export function consoleRoute(console: Pick<PageConsole, 'input' | 'answered' | 'remember'>): RouteHandler {
  return handleWorkItemRoute(CONSOLE_INPUT, async (input, scope) => console.input(scope, input), {
    before: ({ opId }, { key }) => console.answered(key, opId),
    refused: (why, { key }, { opId }) => console.remember(key, opId, why),
  });
}
