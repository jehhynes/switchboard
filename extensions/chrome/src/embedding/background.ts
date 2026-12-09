import { downloadedIcon, shortcutIconFile, shortcutRequest } from './shortcut.js';
import type { ServerRoutes } from '../bridge/server.js';
import type { MessageHandler, MessageHandlers } from '../bridge/messages.js';
import { IframeLauncher } from './iframeLaunch.js';
import { IframeRules, iframeEnabled } from './iframe.js';
import type { IframeLease, IframeSender } from './iframe.js';

export function embeddingHandlers(routes: Promise<ServerRoutes>): MessageHandlers<IframeSender> {
  const shortcut: MessageHandler<IframeSender> = (message, sender, sendResponse) => {
    if ((message as { type?: unknown } | null)?.type !== 'iframe-shortcut') return false;
    const icon = shortcutIconFile(message);
    if (icon === null) {
      sendResponse({ error: 'Ask for the shortcut icon as png or ico.' });
      return true;
    }
    void routes.then(async (server) => {
      sendResponse(await shortcutRequest(sender, server.origin,
        (origin) => iframeEnabled((url, signal) => fetch(url, { credentials: 'include', cache: 'no-store', signal }), origin, server.origin),
        async () => {
          const bytes = new Uint8Array(await (await fetch(chrome.runtime.getURL(icon.asset))).arrayBuffer());
          const data = btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''));
          return downloadedIcon(chrome.downloads, `data:${icon.type};base64,${data}`, icon.filename);
        }));
    }).catch(() => sendResponse({ error: 'Could not save the shortcut icon. Check browser downloads and try again.' }));
    return true;
  };
  const iframe = routes.then((server) => new IframeRules({
    origin: server.origin,
    now: () => Date.now(),
    tab: (id) => chrome.tabs.get(id).then((tab) => tab.url, () => undefined),
    enabled: (origin) => iframeEnabled((url, signal) => fetch(url, { credentials: 'include', cache: 'no-store', signal }), origin, server.origin),
    leases: async () => (await chrome.storage.session.get('iframeLeases'))['iframeLeases'] as Record<string, IframeLease> | undefined ?? {},
    save: (leases) => chrome.storage.session.set({ iframeLeases: leases }),
    rules: () => chrome.declarativeNetRequest.getSessionRules(),
    update: (removeRuleIds, addRules) => chrome.declarativeNetRequest.updateSessionRules({ removeRuleIds, addRules }),
  }));
  const launcher = routes.then((server) => new IframeLauncher({
    remote: server.origin,
    host: chrome.runtime.getURL('iframeHost.html'),
    tabs: () => chrome.tabs.query({}),
    create: (url) => chrome.tabs.create({ url, active: true }),
    update: (id, url) => chrome.tabs.update(id, { active: true, ...(url === undefined ? {} : { url }) }),
    focus: (window) => chrome.windows.update(window, { focused: true }),
  }));
  const cleanup = (run: Promise<unknown>): void => { void run.catch((error: unknown) => console.error('Switchboard could not clear iframe rules', error)); };
  const request: MessageHandler<IframeSender> = (message, sender, sendResponse) => {
    const type = (message as { type?: unknown } | null)?.type;
    if (type !== 'iframe-enable' && type !== 'iframe-disable' && type !== 'iframe-launch' && type !== 'iframe-check') return false;
    void iframe.then((rules) => rules.external(message, sender)).then(async (answer) => {
      if (type === 'iframe-launch' && answer.ok === true) await launcher.then((host) => host.open(sender.origin!, (message as { workItemId?: unknown }).workItemId, (message as { url?: unknown }).url));
      sendResponse(answer);
    }).catch(() => sendResponse({ error: 'Could not open the iframe browser.' }));
    return true;
  };
  chrome.tabs.onRemoved.addListener((id) => cleanup(iframe.then((rules) => rules.remove(id))));
  chrome.tabs.onUpdated.addListener((id, change) => { if (change.url !== undefined) cleanup(iframe.then((rules) => rules.navigated(id))); });
  chrome.alarms.onAlarm.addListener((alarm) => { if (alarm.name === 'iframe-cleanup') cleanup(iframe.then((rules) => rules.sweep())); });
  void Promise.resolve().then(() => cleanup(chrome.alarms.create('iframe-cleanup', { periodInMinutes: 0.5 })));
  cleanup(iframe.then((rules) => rules.sweep()));
  return { 'iframe-shortcut': shortcut, 'iframe-enable': request, 'iframe-disable': request, 'iframe-launch': request, 'iframe-check': request };
}
