// Show earlier messages (architecture.md § Web page): reads the page of the conversation's items before the oldest the page holds into the
// session slice.
import { CONVERSATION_HISTORY } from '@switchboard/shared/routes/conversationRoutes';
import type { Route as Declared } from '@switchboard/shared/routes/route';
import type { Called } from '../connection/call.js';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import type { Answer } from '../connection/request.js';
import type { SessionSlice } from './sessionSlice.js';

/** Calls a declared route (call.ts) with the page key. */
export type CallRoute = <I extends Record<string, unknown>, O>(route: Declared<I, O>, input: NoInfer<I>) => Promise<Called<O, Answer>>;

/** The reader of earlier items, over the page key (connection slice) and the session shown (session slice), whose `earlier` write it gives them. */
export function earlierItems(callRoute: CallRoute, connection: Pick<ConnectionSlice, 'key'>, session: Pick<SessionSlice, 'scope' | 'session' | 'items' | 'earlier'>) {
  return {
    /** Reads the page of items before the oldest the page holds; whether it added any. */
    async read(): Promise<boolean> {
      const oldest = session.items()[0];
      const current = session.session();

      if (current === null) {
        return false;
      }

      const shown = `${connection.key()} ${session.scope()?.scopeGen} ${current.id}`;
      const answer = await callRoute(CONVERSATION_HISTORY, { scopeGen: session.scope()?.scopeGen ?? -1, sessionId: current.id, before: oldest?.id ?? null });

      // A page that moved on meanwhile never takes another conversation's history.
      if ('value' in answer && shown === `${connection.key()} ${session.scope()?.scopeGen} ${session.session()?.id}`) {
        const before = session.items().length;

        session.earlier(answer.value.items, answer.value.more);
        return session.items().length > before;
      }

      return false;
    },
  };
}

export type EarlierItems = ReturnType<typeof earlierItems>;
