import { readSnoozed } from '../bridge/hub.js';
import type { HubRoutes } from '../bridge/hub.js';
import type { MessageHandlers } from '../bridge/messages.js';
import { readBoardTickets } from './pills.js';
import { postSnooze, postUnsnooze, snoozeMessage, unsnoozeMessage } from './snooze.js';

export function githubHandlers(routes: Promise<HubRoutes>): MessageHandlers<unknown> {
  return {
    snoozed: (message, _sender, sendResponse) => {
      if ((message as { type?: unknown } | null)?.type !== 'snoozed') {
        return false;
      }

      void routes.then((hub) => readSnoozed((url, signal) => fetch(url, { cache: 'no-store', signal }), hub)).then(sendResponse);

      return true;
    },

    cards: (message, _sender, sendResponse) => {
      if ((message as { type?: unknown } | null)?.type !== 'cards') {
        return false;
      }

      void routes.then((hub) => readBoardTickets((url, signal) => fetch(url, { cache: 'no-store', signal }), hub)).then(sendResponse);

      return true;
    },

    // The hub accepts a snooze only from an extension Origin, which the service worker's fetch sends (mechanics M23).
    snooze: (message, _sender, sendResponse) => {
      const snooze = snoozeMessage(message);

      if (snooze === null) {
        return false;
      }

      void routes.then((hub) => postSnooze((url, init) => fetch(url, init), snooze.url, snooze.until, hub)).then(sendResponse);

      return true;
    },

    unsnooze: (message, _sender, sendResponse) => {
      const unsnooze = unsnoozeMessage(message);

      if (unsnooze === null) {
        return false;
      }

      void routes.then((hub) => postUnsnooze((url, init) => fetch(url, init), unsnooze.url, hub)).then(sendResponse);

      return true;
    },

  };
}
