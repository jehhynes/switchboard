import { REMOTE_FILE, readLocalPage, readRoutes } from './bridge/hub.js';
import type { HubRoutes } from './bridge/hub.js';
import { messageListener } from './bridge/messages.js';
import type { MessageHandlers } from './bridge/messages.js';
import { embeddingHandlers } from './embedding/background.js';
import { tabGroupHandler } from './tab-group/background.js';

export function startBackground(contentHandlers: (routes: Promise<HubRoutes>) => MessageHandlers<unknown>): void {
  // Defer the first read until every transport and lifecycle listener has been registered.
  const routes = Promise.resolve().then(() => readRoutes((url) => fetch(url), chrome.runtime.getURL(REMOTE_FILE)));
  const runtime: MessageHandlers<unknown> = {
    hub: (_message, _sender, sendResponse) => {
      void routes.then(async (hub) => sendResponse({ origin: hub.origin, page: hub.origin ?? (await readLocalPage((url, signal) => fetch(url, { cache: 'no-store', signal }))) }));
      return true;
    },
    ...contentHandlers(routes),
  };
  chrome.runtime.onMessage.addListener(messageListener(runtime));

  if (!FIREFOX) {
    const embedding = embeddingHandlers(routes);
    const links = tabGroupHandler(routes);

    chrome.runtime.onMessageExternal.addListener(messageListener({ ...embedding, links, open: links }, links));
  }
}
