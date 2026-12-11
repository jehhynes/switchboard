// The page's routes for Continue on another provider…: the dialog's preview and the continue itself, on the work item the page shows.
import { HANDOFF, HANDOFF_PREVIEW } from '@volant/shared/routes/handoffRoutes';
import { pageClosed } from '../access/pageScopes.js';
import { OPERATION_REUSED, operationKey, record, repeated } from '../routes/operations.js';
import type { Operations } from '../routes/operations.js';
import { handleWorkItemRoute } from '../routes/routeHandler.js';
import type { ReplyTo, RouteHandler } from '../routes/routeHandler.js';
import type { Handoffs } from './handoff.js';

export interface HandoffRouteDeps {
  handoffs: Pick<Handoffs, 'preview' | 'continue'>;
  /** The stored operations, so a repeated continue starts nothing more. */
  operations: Operations;
  /** Who holds page key `key`: its sign-in, or null for a key no open page holds. */
  actor(key: string): string | null;
  /** Opens a work item on the page that holds `key`, as its `select` does. */
  show(key: string, workItemId: number): void;
  /** What the page that holds `key` shows, as text to compare; null for no page. */
  shown(key: string): string | null;
  /** Sends each page its work item's entry again. */
  workItemChanged(): void;
  now(): number;
}

export function handoffRoutes(deps: HandoffRouteDeps): RouteHandler[] {
  // A continue while it waits for the stop, by sign-in and `opId`, so a page's retry waits for the same start.
  const starting = new Map<string, { input: string; reply: Promise<ReplyTo<typeof HANDOFF>> }>();
  const operation = (actor: string, opId: string, workItemId: number, provider: string, model: string, note: string | null) => operationKey(actor, 'handoff', opId, [workItemId, provider, model, note]);

  return [
    handleWorkItemRoute(HANDOFF_PREVIEW, async (_input, { workItemId }) => {
      const preview = await deps.handoffs.preview(workItemId);

      return 'refused' in preview ? { status: 409, body: { error: preview.refused } } : { status: 200, body: preview };
    }),
    // Shows the new session on the page, unless it chose another work item or session while the continue waited for the stop. A repeated `opId`
    // of the same sign-in answers the first session, also from a page reconnected under a new key.
    handleWorkItemRoute(
      HANDOFF,
      async ({ opId, provider, model, note }, { key, workItemId }) => {
        const actor = deps.actor(key)!;
        const kept = operation(actor, opId, workItemId, provider, model, note?.trim() || null);
        const waiting = starting.get(`${actor} ${opId}`);

        if (waiting !== undefined) {
          return waiting.input === kept.input ? waiting.reply : { status: 409, body: { error: OPERATION_REUSED } };
        }

        const reply = (async (): Promise<ReplyTo<typeof HANDOFF>> => {
          const before = deps.shown(key);
          const made = await deps.handoffs.continue(workItemId, provider, model, note?.trim() || null, (sessionId) => record(deps.operations, kept, { workItemId, sessionId }, deps.now()));

          if ('refused' in made) {
            return { status: 409, body: { error: made.refused } };
          }

          if (deps.shown(key) === before) {
            deps.show(key, workItemId);
          }

          deps.workItemChanged();
          return { status: 200, body: { workItemId, sessionId: made.sessionId } };
        })();

        starting.set(`${actor} ${opId}`, { input: kept.input, reply });

        try {
          return await reply;
        } finally {
          starting.delete(`${actor} ${opId}`);
        }
      },
      {
        // The sign-in and a repeat before the scope generation is checked, since a page that reconnects retries under a new key and scope generation.
        before: ({ opId, provider, model, note }, { key }, shown) => {
          const actor = deps.actor(key);

          if (actor === null) {
            return pageClosed();
          }

          return shown?.workItemId == null ? undefined : (repeated<{ workItemId: number; sessionId: string }>(deps.operations, operation(actor, opId, shown.workItemId, provider, model, note?.trim() || null)) ?? undefined);
        },
      },
    ),
  ];
}
