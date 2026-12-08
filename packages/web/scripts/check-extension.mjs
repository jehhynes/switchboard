import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { chromium } from 'playwright-core';
import { BROWSER_EXTENSION_ID, EXTENSION_PORT } from '@switchboard/shared/folders/serverRecord';
import { extensionChromium } from './extension-chromium.mjs';
import { waitForExtension, withExtensionBrowser } from './extension-browser.mjs';

const dist = resolve(import.meta.dirname, '../../../extensions/chrome/dist');
const origin = 'http://127.0.0.1:32101';
const website = 'http://localhost:32102/article';
const bridge = 'http://127.0.0.1:' + EXTENSION_PORT;
let enabled = false;
let verifiedOrigins = [origin];

function respond(request, response) {
  const url = request.url;
  response.setHeader('Cache-Control', 'no-store');
  if (url === bridge + '/iframe' || url === origin + '/v1/browser/iframe') {
    response.setHeader('Content-Type', 'application/json');
    response.end(JSON.stringify(url.startsWith(bridge) ? { enabled: true, origins: verifiedOrigins } : { enabled }));
  } else if (url === origin + '/page/') {
    response.setHeader('Content-Type', 'text/html');
    response.end('<title>Test page</title><p>Switchboard child</p>');
  } else if (url === website) {
    response.setHeader('Content-Type', 'text/html');
    response.setHeader('X-Frame-Options', 'DENY');
    response.end('<label>Draft <input></label>');
  } else {
    response.writeHead(404).end();
  }
}

function message(frame, payload) {
  return frame.evaluate(([id, data]) => chrome.runtime.sendMessage(id, data), [BROWSER_EXTENSION_ID, payload]);
}

async function check(context) {
  context.setDefaultTimeout(8_000);
  const page = await context.newPage();
  await page.goto(origin + '/page/');
  assert.match((await message(page, { type: 'iframe-check' })).error, /off or .*signed out/);
  enabled = true;
  assert.deepEqual(await message(page, { type: 'iframe-check' }), { ok: true });
  console.log('Messaging answers the page through the packaged worker.');

  const [host, answer] = await Promise.all([context.waitForEvent('page'), message(page, { type: 'iframe-launch', workItemId: null, url: website })]);
  assert.deepEqual(answer, { ok: true });
  const app = host.frameLocator('#app');
  await app.getByText('Switchboard child').waitFor();
  const child = host.frame({ url: origin + '/page/' });
  assert.deepEqual(await message(child, { type: 'iframe-enable', urls: [website] }), { ok: true });
  const report = (seq, visible) => child.evaluate((data) => parent.postMessage(data, '*'), {
    type: 'switchboard-iframe', item: 1, tabs: [website], epoch: 'check', seq,
    ...(visible ? { url: website, left: 0, top: 0, width: 250, height: 100, holes: [], dim: 0, modal: false } : {}),
  });
  await report(1, true);
  const draft = host.frameLocator('.browser').getByLabel('Draft');
  await draft.fill('unsaved text');
  verifiedOrigins = [];
  await host.evaluate(() => window.dispatchEvent(new Event('online')));
  await host.getByText(/Sign in to Switchboard and enable/).waitFor();
  assert.equal(await host.locator('#app').isVisible(), false);
  const frame = host.locator('.browser');
  assert.equal(await frame.isVisible(), false, 'Revoking host authority must hide the open website');

  // Wait for the host to receive the new report before checking the effect of its message listener.
  await host.evaluate(() => {
    window.reportDelivered = new Promise((done) => {
      function received(event) {
        if (event.source !== document.querySelector('#app').contentWindow || event.data?.seq !== 2) return;
        window.removeEventListener('message', received);
        done();
      }
      window.addEventListener('message', received);
    });
  });
  await report(2, true);
  await host.evaluate(() => window.reportDelivered);
  assert.equal(await frame.isVisible(), false, 'A report after revocation must leave the website hidden');
  verifiedOrigins = [origin];
  enabled = false;
  await host.evaluate(() => window.dispatchEvent(new Event('online')));
  await host.getByText(/Embedded browser tabs is off/).waitFor();
  assert.equal(await host.locator('#app').isVisible(), false);
  enabled = true;
  await host.evaluate(() => window.dispatchEvent(new Event('online')));
  await app.getByText('Switchboard child').waitFor();
  console.log('The host hides the child on refusal and restores it after verification.');

  await report(3, true);
  await draft.waitFor();
  await report(4, false);
  await host.locator('.browser').waitFor({ state: 'hidden' });
  await report(5, true);
  await draft.waitFor();
  assert.equal(await draft.inputValue(), 'unsaved text');
  console.log('The hosted frame retains its document across tab switches.');

  // An unleased rule marks the end of the live sweep, even when all the leased rules survive.
  const { active, marker } = await host.evaluate(async () => {
    const rules = await chrome.declarativeNetRequest.getSessionRules();
    const { iframeLeases } = await chrome.storage.session.get('iframeLeases');
    const leases = Object.values(iframeLeases);
    if (leases.length !== 1 || leases[0].until <= Date.now()) throw new Error('Expected one live lease');
    if (!rules.length) throw new Error('Missing active frame rules');
    if (!await chrome.alarms.get('iframe-cleanup')) throw new Error('Missing cleanup alarm');
    const marker = Math.max(...rules.map((rule) => rule.id)) + 1;
    await chrome.declarativeNetRequest.updateSessionRules({ addRules: [{ ...rules[0], id: marker }] });
    await chrome.alarms.create('iframe-cleanup', { when: Date.now() });
    return { active: rules.map((rule) => rule.id).sort(), marker };
  });
  const rules = () => host.evaluate(() => chrome.declarativeNetRequest.getSessionRules());
  await waitForExtension('Sweep of the unleased rule', async () => !(await rules()).some((rule) => rule.id === marker));
  // The worker handles this check after the sweep has saved its leases.
  assert.deepEqual(await message(child, { type: 'iframe-check' }), { ok: true });
  assert.deepEqual((await rules()).map((rule) => rule.id).sort(), active, 'The live lease must keep its frame rules');

  await host.evaluate(async () => {
    const { iframeLeases } = await chrome.storage.session.get('iframeLeases');
    Object.values(iframeLeases)[0].until = Date.now() - 1;
    await chrome.storage.session.set({ iframeLeases });
    await chrome.alarms.create('iframe-cleanup', { when: Date.now() });
  });
  await waitForExtension('Removal of expired frame rules', async () =>
    (await rules()).length === 0);
  console.log('The cleanup alarm removes the expired frame rules.');
}

const command = extensionChromium();
if (process.argv.includes('--find-chromium')) {
  console.log(command);
  process.exit(0);
}
await withExtensionBrowser({
  command,
  // Ubuntu 24.04 forbids the unprivileged user namespaces Chromium's sandbox needs, and Chromium aborts there; Playwright's own launches drop the
  // sandbox for the same reason.
  args: (profile, port) => [
    '--no-sandbox', '--headless=new', '--disable-background-networking', '--disable-component-update', '--disable-sync',
    '--no-first-run', '--disable-default-apps', '--remote-debugging-port=0', '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
    '--proxy-server=http://127.0.0.1:' + port, '--proxy-bypass-list=<-loopback>',
    '--user-data-dir=' + profile, '--disable-extensions-except=' + dist, '--load-extension=' + dist, 'about:blank',
  ],
  respond, portFile: 'DevToolsActivePort', readPort: (text) => Number(text.split('\n')[0]),
  connect: (port) => chromium.connectOverCDP('http://127.0.0.1:' + port, { timeout: 8_000 }),
}, async (browser, onClose) => {
  onClose(async () => (await browser.newBrowserCDPSession()).send('Browser.close'));
  await check(browser.contexts()[0]);
});
