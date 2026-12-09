// The page's commands (architecture.md § Web page, Requests): each posts with the page key and an `opId`, and fails at once while the page is
// offline or signed out.
import type { Route as Declared } from '@switchboard/shared/routes/route';
import { call } from './call.js';
import type { Called } from './call.js';
import type { ConnectionSlice } from './connectionSlice.js';
import { COMMAND_MS, FAILURE_TEXT, request } from './request.js';
import type { Answer, RequestDeps } from './request.js';

export interface CommandOptions {
  timeout?: number;
  /** Tries a transient failure again for this long with the same `opId`, for a command the server runs once per `opId`. */
  retryFor?: number;
  opId?: string;
}

export function pageCommands(timers: RequestDeps, link: Pick<ConnectionSlice, 'state' | 'key' | 'whenLive' | 'check'>, now: () => number) {
  let opId = 0;
  const newOp = (): string => `${now().toString(36)}-${(++opId).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  /**
   * Posts a page command. Each try is built afresh, so a retry names the page key and scope generation the page has then; a body that names
   * `pageKey` posts with that key instead.
   */
  const post = async (name: string, body: Record<string, unknown> | (() => Record<string, unknown>), options: CommandOptions = {}): Promise<Answer> => {
    const offline = link.state();

    if (offline === 'offline' || offline === 'signedOut') {
      return { status: 0, body: { error: offline === 'offline' ? FAILURE_TEXT.network : FAILURE_TEXT.signedOut }, failure: offline === 'offline' ? 'network' : 'signedOut' };
    }

    const op = options.opId ?? newOp();
    const answer = await request(
      timers,
      `/v1/conversation/${name}`,
      () => ({ method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pageKey: link.key(), opId: op, ...(typeof body === 'function' ? body() : body) }) }),
      { timeout: options.timeout ?? COMMAND_MS, retryFor: options.retryFor ?? 0, ready: (ms) => link.whenLive(ms), now: () => Date.now() },
    );

    // The sign-in may have gone with the stream still open: the connection asks the server.
    if (answer.status === 401) {
      link.check();
    }

    return answer;
  };

  return {
    post,
    newOp,
    /** Calls a declared route (call.ts) with the page key. */
    callRoute: <I extends Record<string, unknown>, O>(route: Declared<I, O>, input: NoInfer<I>): Promise<Called<O, Answer>> => call<I, O, Answer>(post, route, input),
    /**
     * Calls a declared route whose `opId` makes a repeat harmless: a transient failure is tried again for `retryFor`, each try with the input
     * `build` gives then, so it names the scope generation the page has then.
     */
    callRetrying: <I extends Record<string, unknown>, O>(route: Declared<I, O>, build: () => NoInfer<I>, retryFor: number): Promise<Called<O, Answer>> =>
      call<I, O, Answer>((name, _first, { timeout }) => post(name, build, { timeout, retryFor }), route, build()),
  };
}
