import { builtInSource } from '@switchboard/domain/sources/builtInSources';
import { NEW_SESSION_TITLE } from '@switchboard/domain/transitions/adhoc';
import type { FlowEvent, FlowResult } from '@switchboard/core/transitions/flow';
import type { WorkQueries } from '@switchboard/core/db/work';

/**
 * Titles a standalone conversation (PRD R122): with the name its provider gives it, and until then with a short label from its first message, sent
 * to the flow only while the conversation still has the new session's title.
 */
export function conversationTitles(work: Pick<WorkQueries, 'workItem' | 'ticket'>, send: (event: FlowEvent) => FlowResult) {
  return {
    providerTitle(workItemId: number, title: string, origin: 'provider-manual' | 'provider-auto'): void {
      send({ type: 'conversation-title', workItemId, text: title, origin });
    },
    messageAdded(workItemId: number, text: string): void {
      const item = work.workItem(workItemId);
      const ticket = item === null ? null : work.ticket(item.ticketId);

      if (ticket !== null && builtInSource(ticket.source)?.conversationTitles === true && ticket.title === NEW_SESSION_TITLE && item?.interactive) {
        send({ type: 'conversation-title', workItemId, text });
      }
    },
  };
}
