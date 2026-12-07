// The server's ports the composer's modules call through (architecture.md § Web page, Requests).
import type { Route as Declared } from '@switchboard/core/route';
import type { Called } from '../connection/call.js';
import type { Answer, RequestDeps } from '../connection/request.js';

export interface ComposerServer {
  /** Fetch and timers, for the reads and uploads that go outside the page's commands. */
  requests: RequestDeps;
  /** Calls a declared route (call.ts) with the page key. */
  callRoute<I extends Record<string, unknown>, O>(route: Declared<I, O>, input: NoInfer<I>): Promise<Called<O, Answer>>;
  /** Calls a declared route whose `opId` makes a repeat harmless, trying a transient failure again for `retryFor` with the input `build` gives then. */
  callRetrying<I extends Record<string, unknown>, O>(route: Declared<I, O>, build: () => NoInfer<I>, retryFor: number): Promise<Called<O, Answer>>;
  newOp(): string;
  /** The server answered 401: the connection asks whether the sign-in is gone. */
  expired(): void;
}
