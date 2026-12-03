import { readSnoozed } from '../bridge/server.js';
import type { ServerRoutes } from '../bridge/server.js';
import type { MessageHandlers } from '../bridge/messages.js';
import { readBoardTickets } from './pills.js';
import { postSnooze, postUnsnooze, snoozeMessage, unsnoozeMessage } from './snooze.js';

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

    // The server accepts a snooze only from an extension Origin, which the service worker's fetch sends (mechanics M23).
    snooze: (message, _sender, sendResponse) => {
      const snooze = snoozeMessage(message);

      if (snooze === null) {
        return false;
      }

      void routes.then((server) => postSnooze((url, init) => fetch(url, init), snooze.url, snooze.until, server)).then(sendResponse);

      return true;
    },

    unsnooze: (message, _sender, sendResponse) => {
      const unsnooze = unsnoozeMessage(message);

      if (unsnooze === null) {
        return false;
      }

      void routes.then((server) => postUnsnooze((url, init) => fetch(url, init), unsnooze.url, server)).then(sendResponse);

      return true;
    },

  };
}
