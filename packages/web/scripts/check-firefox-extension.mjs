import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { EXTENSION_PORT } from '@switchboard/shared/folders/serverRecord';
import { waitForExtension, withExtensionBrowser } from './extension-browser.mjs';

const extensions = resolve(import.meta.dirname, '../../../extensions');
const fixtures = join(extensions, 'chrome/src/github/test/fixtures');
const board = 'https://github.com/orgs/github/projects/4247';
const issue = 'https://github.com/github/roadmap/issues/1035';
const bridge = 'http://127.0.0.1:' + EXTENSION_PORT;
const answers = new Map([
  [bridge + '/snoozed', { urls: [issue] }],
  [bridge + '/cards', { cards: [] }],
  [bridge + '/iframe', { enabled: false, origins: [] }],
]);
function respond(request, response) {
  if (!answers.has(request.url)) return response.writeHead(404).end();
  response.setHeader('Content-Type', 'application/json');
  response.end(JSON.stringify(answers.get(request.url)));
}

async function run(socket, onClose) {
  let failCheck;
  const failure = new Promise((_, fail) => { failCheck = fail; });
  let id = 0;
  const pending = new Map();
  const send = (method, params) => new Promise((done, fail) => {
    pending.set(++id, { done, fail });
    socket.send(JSON.stringify({ id, method, params }));
  });
  const pages = new Map([[board, 'column.html'], [issue, 'layout-issue.html']]);
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.type === 'event' && message.method === 'network.beforeRequestSent' && message.params.isBlocked) {
      const { request, url } = message.params.request;
      const html = readFileSync(join(fixtures, pages.get(url)), 'utf8');
      void send('network.provideResponse', { request, statusCode: 200, headers: [
        { name: 'Content-Type', value: { type: 'string', value: 'text/html' } },
      ], body: { type: 'base64', value: Buffer.from(html).toString('base64') } }).catch(failCheck);
    } else if (pending.has(message.id)) {
      const { done, fail } = pending.get(message.id);
      pending.delete(message.id);
      if (message.type === 'error') fail(new Error(message.error + ': ' + message.message));
      else done(message.result);
    }
  };
  async function smoke() {
    await send('session.new', { capabilities: {} });
    await send('webExtension.install', { extensionData: { type: 'path', path: join(extensions, 'firefox/dist') } });
    await send('session.subscribe', { events: ['network.beforeRequestSent'] });
    await send('network.addIntercept', { phases: ['beforeRequestSent'], urlPatterns: [...pages.keys()].map((pattern) => ({ type: 'string', pattern })) });
    const { contexts: [tab] } = await send('browsingContext.getTree', {});
    const context = tab.context;
    const go = (url) => send('browsingContext.navigate', { context, url, wait: 'complete' });
    const evaluate = async (expression) => {
      const result = await send('script.evaluate', { expression, target: { context }, awaitPromise: true });
      if (result.type === 'exception') throw new Error(result.exceptionDetails.text);
      return result.result.value;
    };
    await go(board);
    const toggle = "document.querySelector('.switchboard-snoozed-toggle')";
    const card = "document.querySelector('[data-board-card-id=\"88050488\"]')";
    await waitForExtension('Snoozed card toggle', () => evaluate(toggle + "?.textContent === 'Show 1 snoozed card'"));
    assert.equal(await evaluate('getComputedStyle(' + card + ').display'), 'none');
    await evaluate(toggle + '.click()');
    assert.notEqual(await evaluate('getComputedStyle(' + card + ').display'), 'none');
    console.log('Firefox shows the snoozed card when its board toggle is pressed.');

    await go(issue);
    const toggleSidebar = "document.querySelector('[data-switchboard-layout=\"sidebarHidden\"]')";
    const sidebar = "getComputedStyle(document.querySelector('[data-testid=\"issue-viewer-metadata-container\"]')).display";
    await waitForExtension('Sidebar toggle', () => evaluate('!!' + toggleSidebar));
    assert.notEqual(await evaluate(sidebar), 'none');
    await evaluate(toggleSidebar + '.click()');
    assert.equal(await evaluate(sidebar), 'none');
    await send('browsingContext.reload', { context, wait: 'complete' });
    assert.equal(await evaluate(sidebar), 'none');
    console.log('Firefox keeps the sidebar hidden after reload.');
  }
  onClose(async () => {
    try { await send('browser.close', {}); }
    finally { socket.close(); }
  });
  await Promise.race([smoke(), failure]);
}
await withExtensionBrowser({
  command: process.env.SWITCHBOARD_FIREFOX || 'firefox',
  args(profile, port) {
    const prefs = {
      'network.proxy.type': 1, 'network.proxy.http': '127.0.0.1', 'network.proxy.http_port': port,
      'network.proxy.ssl': '127.0.0.1', 'network.proxy.ssl_port': port,
      'network.proxy.failover_direct': false, 'network.proxy.allow_hijacking_localhost': true, 'network.proxy.no_proxies_on': '',
      'network.dns.disablePrefetch': true, 'network.trr.mode': 5, 'network.captive-portal-service.enabled': false,
    };
    writeFileSync(join(profile, 'user.js'), Object.entries(prefs).map(([k, v]) => 'user_pref(' + JSON.stringify(k) + ', ' + JSON.stringify(v) + ');').join('\n'));
    return ['--headless', '--no-remote', '--profile', profile, '--remote-debugging-port=0'];
  },
  respond, portFile: 'WebDriverBiDiServer.json', readPort: (text) => JSON.parse(text).ws_port,
  async connect(port) {
    const socket = new WebSocket('ws://127.0.0.1:' + port + '/session');
    await new Promise((done, fail) => { socket.onopen = done; socket.onerror = () => fail(new Error('WebDriver BiDi refused the connection')); });
    return socket;
  },
}, run);
