// Resume: starts the ended session the page shows again, and holds whether a resume is on its way, which the
// ended session's note shows; and Stop session in the note of an earlier session still running. Only this module writes the `resume` slice.
import { RESUME, SESSION_STOP } from '@volant/shared/routes/sessionInputRoutes';
import type { Store } from '../shell/store.js';
import type { Toast } from '../shell/toast.js';
import type { CallRoute } from './earlierItems.js';
import type { SessionSlice } from './sessionSlice.js';

/** Adds the `resume` slice to the store and gives the resume command and whether one is on its way. */
export function resume(store: Store, deps: { callRoute: CallRoute; session: Pick<SessionSlice, 'scope' | 'session'>; newOp(): string; toast: Pick<Toast, 'refuse'> }) {
  const slice = store.own<'resume', boolean>('resume', false);

  return {
    /** Whether a resume is on its way. */
    resuming: (): boolean => slice.get(),
    subscribe: slice.subscribe,
    /** Resumes the session shown when it ended and no resume is on its way; a refusal says why in the toast. */
    async resume(): Promise<void> {
      const ended = deps.session.session();

      if (ended === null || ended.state !== 'ended' || slice.get()) {
        return;
      }

      slice.set(true);

      const answer = await deps.callRoute(RESUME, { scopeGen: deps.session.scope()?.scopeGen ?? -1, opId: deps.newOp(), sessionId: ended.id });

      slice.set(false);
      deps.toast.refuse('value' in answer ? null : String(answer.failed.body['error'] ?? `The session did not resume (status ${answer.failed.status}).`));
    },
    /** Stops the earlier session shown while it still runs beside the current one; a refusal says why in the toast. */
    async stop(sessionId: string): Promise<void> {
      const answer = await deps.callRoute(SESSION_STOP, { scopeGen: deps.session.scope()?.scopeGen ?? -1, opId: deps.newOp(), sessionId });

      deps.toast.refuse('value' in answer ? null : String(answer.failed.body['error'] ?? `The session did not stop (status ${answer.failed.status}).`));
    },
  };
}

export type Resume = ReturnType<typeof resume>;
