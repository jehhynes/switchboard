import { readSnoozed } from '../bridge/server.js';
import type { ServerRoutes } from '../bridge/server.js';
import type { MessageHandlers } from '../bridge/messages.js';
import { readBoardTickets } from './pills.js';

export function githubHandlers(routes: Promise<ServerRoutes>): MessageHandlers<unknown> {
  return {
    snoozed: (message, _sender, sendResponse) => {
      if ((message as { type?: unknown } | null)?.type !== 'snoozed') {
        return false;
      }

      void routes.then((server) => readSnoozed((url, signal) => fetch(url, { cache: 'no-store', signal }), server)).then(sendResponse);

      return true;
    },

    cards: (message, _sender, sendResponse) => {
      if ((message as { type?: unknown } | null)?.type !== 'cards') {
        return false;
      }

      void routes.then((server) => readBoardTickets((url, signal) => fetch(url, { cache: 'no-store', signal }), server)).then(sendResponse);

      return true;
    },
  };
}
