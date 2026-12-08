import type { LinkKinds } from '@switchboard/domain/links/linkKinds';
import type { ServerRoutes } from './bridge/server.js';
import { messageListener } from './bridge/messages.js';
import { embeddingHandlers } from './embedding/background.js';
import { tabGroupHandler } from './tab-group/background.js';

/** Chromium's messages from the page: embedded tabs and the tab group, which tells links apart by `linkKinds`. */
export function startExternal(routes: Promise<ServerRoutes>, linkKinds: LinkKinds): void {
  const embedding = embeddingHandlers(routes);
  const links = tabGroupHandler(routes, linkKinds);
  chrome.runtime.onMessageExternal.addListener(messageListener({ ...embedding, links, open: links }, links));
}
