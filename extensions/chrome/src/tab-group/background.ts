import { GROUP_TITLE, answerLink, linkOpener, linkRequest, placedKinds } from './tabs.js';
import type { Tabs } from './tabs.js';
import type { ServerRoutes } from '../bridge/server.js';
import type { MessageHandler } from '../bridge/messages.js';
import type { IframeSender } from '../embedding/iframe.js';
import type { LinkKinds } from '@switchboard/domain/links/linkKinds';

/** Opens the page's links in the Switchboard tab group, one tab per kind of `linkKinds` or site. */
export function tabGroupHandler(routes: Promise<ServerRoutes>, linkKinds: LinkKinds): MessageHandler<IframeSender> {
  const kinds = placedKinds(chrome.storage.session);
  const tabs: Tabs = {
    window: () => chrome.windows.getLastFocused({ windowTypes: ['normal'] }).then((window) => window.id ?? null, () => null),
    group: async (windowId) => {
      const groups = await chrome.tabGroups.query({ title: GROUP_TITLE });
      const group = groups.find((one) => one.windowId === windowId) ?? groups[0];

      if (group === undefined) {
        return null;
      }

      const inGroup = (await chrome.tabs.query({ groupId: group.id })).flatMap((tab) => (tab.id === undefined ? [] : [{ id: tab.id, url: tab.pendingUrl ?? tab.url ?? '' }]));
      const placed = await kinds.of(inGroup.map((tab) => tab.id));

      return { id: group.id, windowId: group.windowId, tabs: inGroup.map((tab) => ({ ...tab, kind: placed.get(tab.id) })) };
    },
    create: async (windowId, url) => {
      if (windowId === null) {
        const window = await chrome.windows.create({ type: 'normal', url, focused: true });

        return { tabId: window.tabs![0]!.id!, windowId: window.id! };
      }

      return { tabId: (await chrome.tabs.create({ windowId, url, active: true })).id!, windowId };
    },
    join: async (tabId, windowId, groupId) => {
      if (groupId !== null) {
        await chrome.tabs.group({ tabIds: tabId, groupId });
        return;
      }

      const created = await chrome.tabs.group({ tabIds: tabId, createProperties: { windowId } });

      await chrome.tabGroups.update(created, { title: GROUP_TITLE, color: 'cyan' });
    },
    remember: kinds.remember,
    load: async (tabId, url) => void (await chrome.tabs.update(tabId, { url })),
    show: async (tabId, windowId) => {
      await chrome.tabs.update(tabId, { active: true });
      await chrome.windows.update(windowId, { focused: true });
    },
  };
  const open = linkOpener(linkKinds, tabs);

  // The page wakes the service worker, which Chrome stops while no socket keeps it busy, hands it the pairing token, and has its links opened in
  // the tab group.
  const request: MessageHandler<IframeSender> = (message, sender, sendResponse) => {
    if (String((message as { type?: unknown } | null)?.type).startsWith('iframe-')) return false;
    const link = linkRequest(message);

    void routes.then(async (server) => sendResponse(link !== null ? await answerLink(link, sender.origin, server.origin, open) : null));
    return true;
  };
  chrome.tabs.onRemoved.addListener((tabId) => {
    void kinds.forget(tabId).catch((error: unknown) => console.error('Switchboard could not forget a closed tab', error));
  });
  // A tab taken out of the group, or into another group, no longer has the kind it was opened for; dragged back in, it has its address's kind.
  chrome.tabs.onUpdated.addListener((tabId, change) => {
    const groupId = change.groupId;

    if (groupId === undefined) {
      return;
    }

    void (groupId === -1 ? Promise.resolve(true) : chrome.tabGroups.get(groupId).then((group) => group.title !== GROUP_TITLE))
      .then((left) => (left ? kinds.forget(tabId) : undefined))
      .catch((error: unknown) => console.error('Switchboard could not forget a tab that left its group', error));
  });
  return request;
}
