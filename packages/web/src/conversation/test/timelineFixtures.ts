import type { MessageView } from '@volant/shared/routes/conversationRoutes';
import type { ArtifactView } from '@volant/shared/routes/fileRoutes';
import type { SessionView } from '@volant/shared/routes/sessionRoutes';
import type { CurrentSpan } from '@volant/shared/routes/selectionRoutes';
import { NOTHING } from '../../test/pageFixtures.js';
import type { Shown } from '../../test/pageFixtures.js';

export const message = (id: string, at: number): MessageView => ({ type: 'message', id, sessionId: 's', workItemId: 1, at, ord: at, provisional: false, withdrawn: false, origin: 'typed', text: id, delivery: 'sent', error: null });
export const artifact = (path: string, updatedAt: number): ArtifactView => ({ path, owner: 'chat', kind: 'page', title: path, ext: 'md', type: 'markdown', updatedAt });
export const session = (patch: Partial<SessionView> = {}): SessionView => ({ id: 's', title: 'Task session s', state: 'idle', waitingFor: null, launch: 'L', current: true, conversation: 'full', reason: null, interactions: [], background: null, context: null, limit: null, ...patch });
/**
 * A page showing work item 1, whose current session started at 300 after earlier sessions e2 (200) and e1 (100), shown as `shown`; `spans`
 * gives each session's spans by ID, `s` for the current one, else each was current from its start to the next one's.
 */
export const showing = (shown: string | null, spans: Partial<Record<'s' | 'e1' | 'e2', CurrentSpan[]>> = {}): Shown => ({
  ...NOTHING,
  connected: true,
  session: session(),
  scope: {
    kind: 'page',
    key: 'k',
    folder: 'D:/w',
    title: 'Fix it',
    scopeGen: 1,
    workItemId: 1,
    cwd: 'D:/w',
    sessionId: shown ?? 's',
    ...(shown === null ? {} : { earlier: true }),
    workItem: {
        workItemId: 1,
        title: 'Fix it',
        sessionId: 's',
        state: 'idle',
        conversation: 'full',
        unread: 0,
        sessionSpans: spans.s ?? [{ from: 300 }],
        sessions: [
          { sessionId: 'e2', title: 'Task session e2', state: 'ended', startedAt: 200, spans: spans.e2 ?? [{ from: 200, to: 300 }] },
          { sessionId: 'e1', title: 'Worktree setup session', state: 'ended', startedAt: 100, spans: spans.e1 ?? [{ from: 100, to: 200 }] },
        ],
      },
  },
});
