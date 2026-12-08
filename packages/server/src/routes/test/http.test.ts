import { request } from 'node:http';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Paused } from '../../activity.js';
import { call } from '../../lifecycle/http.js';
import { PageAccess } from '../../access/pageAccess.js';
import { listenHttp } from '../http.js';
import { handleRoute } from '../routeHandler.js';
import { controlRoute } from './declared.js';
import type { HttpServer, HttpServerOptions } from '../http.js';
import { openStream, until } from '../../test/helpers.js';
import { migrated } from '../../test/migrated.js';

const identity = { server: 'switchboard', protocol: 1, version: '0.1.0', pid: 99 };

let http: HttpServer;

afterEach(async () => {
  await http.close();
});

/** The web page's routes with a page key per stream, `key-1` first, and a conversation that `opens` counts. */
function withPage(opens: { count: number } = { count: 0 }): Pick<HttpServerOptions, 'page' | 'conversation'> {
  let keys = 0;

  return {
    page: { access: new PageAccess(migrated.open().access), asset: () => null, opened: () => `key-${++keys}`, isPage: (key) => key.startsWith('key-'), scopes: { isPage: (key) => key.startsWith('key-'), scope: () => null, storedSession: () => null } },
    conversation: (_key, write) => {
      opens.count++;
      write('event: hello\ndata: {}\n\n');
      return { close: () => {} };
    },
  };
}

/** Signs in to the page with a one-time link and opens a page's conversation stream; null when the server refuses it. */
async function openPage(s: HttpServer): Promise<{ close(): void } | null> {
  const link = new URL(JSON.parse((await call(s.port, 'POST', '/page/link', s.token))!.body).url);
  const cookie = await new Promise<string>((resolve) => request({ host: '127.0.0.1', port: s.port, path: `${link.pathname}${link.search}` }, (response) => (response.resume(), resolve(String(response.headers['set-cookie']).split(';')[0]!))).end());

  return openStream(s.port, '/v1/conversation/events?page=1', { Cookie: cookie });
}

describe('listenHttp', () => {
  it('answers /server without a token', async () => {
    http = await listenHttp({ identity, onShutdown: () => {} });

    const reply = await call(http.port, 'GET', '/server', null);

    expect(reply?.status).toBe(200);
    expect(JSON.parse(reply!.body)).toEqual(identity);
  });

  it('refuses other paths without the token', async () => {
    const onShutdown = vi.fn();

    http = await listenHttp({ identity, onShutdown });

    expect((await call(http.port, 'GET', '/status', null))?.status).toBe(401);
    expect((await call(http.port, 'GET', '/status', 'wrong'))?.status).toBe(401);
    expect((await call(http.port, 'POST', '/shutdown', `${http.token}x`))?.status).toBe(401);
    expect(onShutdown).not.toHaveBeenCalled();
  });

  it('answers /status with the token', async () => {
    http = await listenHttp({ identity, onShutdown: () => {} });

    const reply = await call(http.port, 'GET', '/status', http.token);

    expect(reply?.status).toBe(200);
    expect(JSON.parse(reply!.body)).toEqual(identity);
  });

  it('returns 404 for an unknown path or method with the token', async () => {
    http = await listenHttp({ identity, onShutdown: () => {} });

    expect((await call(http.port, 'GET', '/nothing', http.token))?.status).toBe(404);
    expect((await call(http.port, 'POST', '/status', http.token))?.status).toBe(404);
    // VS Code windows' and the dock's streams and reports are gone; a page's conversation stream needs its cookie and `page`.
    expect((await call(http.port, 'GET', '/events', http.token))?.status).toBe(404);
    expect((await call(http.port, 'GET', '/dock/events', http.token))?.status).toBe(404);
    expect((await call(http.port, 'GET', '/v1/conversation/events?pageKey=key-1', http.token))?.status).toBe(404);
    expect((await call(http.port, 'POST', '/window/focus', http.token, 2000, { pageKey: 'key-1', focused: true }))?.status).toBe(404);
    expect((await call(http.port, 'POST', '/window/theme', http.token, 2000, { theme: 'dark', at: 1 }))?.status).toBe(404);
  });

  it('calls onShutdown for an authorized shutdown', async () => {
    const onShutdown = vi.fn();

    http = await listenHttp({ identity, onShutdown });

    expect((await call(http.port, 'POST', '/shutdown', http.token))?.status).toBe(200);
    expect(onShutdown).toHaveBeenCalledTimes(1);
  });

  it('tracks connected page streams', async () => {
    let time = 1000;

    http = await listenHttp({ identity, onShutdown: () => {}, now: () => time, ...withPage() });

    expect(http.clients()).toBe(0);
    expect(http.emptySince()).toBe(1000);

    const first = await openPage(http);
    const second = await openPage(http);

    expect(first).not.toBeNull();
    expect(second).not.toBeNull();
    expect(http.clients()).toBe(2);
    expect(http.emptySince()).toBeNull();

    time = 2000;
    first!.close();
    await until(() => (http.clients() === 1 ? true : null));
    expect(http.emptySince()).toBeNull();

    time = 3000;
    second!.close();
    await until(() => (http.clients() === 0 ? true : null));
    expect(http.emptySince()).toBe(3000);
  });
});

describe('listenHttp routes and state', () => {
  it('sends JSON bodies to POST handlers, refuses bad JSON, and reports handler errors', async () => {
    http = await listenHttp({
      identity,
      onShutdown: () => {},
      routes: [handleRoute(controlRoute('/echo'), async (body) => ({ status: 200, body: { got: body } })), handleRoute(controlRoute('/boom'), async () => Promise.reject(new Error('broken')))],
    });

    expect(await call(http.port, 'POST', '/echo', http.token, 2000, { a: 1 })).toEqual({ status: 200, body: '{"got":{"a":1}}' });
    expect((await call(http.port, 'POST', '/boom', http.token, 2000, {}))?.status).toBe(500);
    expect(await (await fetch(`http://127.0.0.1:${http.port}/echo`, { method: 'POST', headers: { Authorization: `Bearer ${http.token}` }, body: 'not JSON' })).text()).toBe('{"error":"body is not JSON","code":"invalid-input"}');
    // An empty body reads as {}, as `server.js stop` sends none.
    expect(await call(http.port, 'POST', '/echo', http.token)).toEqual({ status: 200, body: '{"got":{}}' });
    expect((await call(http.port, 'POST', '/echo', null, 2000, {}))?.status).toBe(401);
  });

  it('opens no page stream once views stop, because the server then closes the app behind them', async () => {
    const opens = { count: 0 };

    http = await listenHttp({ identity, onShutdown: () => {}, ...withPage(opens) });

    expect(await openPage(http)).not.toBeNull();
    await until(() => (http.clients() === 1 ? true : null));
    // The server's stop: views stop, the app closes, and requests on open connections still arrive before the server closes.
    http.stopViews();
    expect(await openPage(http)).toBeNull();
    expect(opens.count).toBe(1);
    expect(http.clients()).toBe(1);
  });
});

describe('listenHttp restart support', () => {
  it('counts POST requests until they are answered and answers 503 with the reason to every POST once held', async () => {
    let release: () => void = () => {};

    http = await listenHttp({ identity, onShutdown: () => {}, routes: [handleRoute(controlRoute('/slow'), () => new Promise((done) => (release = () => done({ status: 200, body: {} })))), handleRoute(controlRoute('/fast'), async () => ({ status: 200, body: {} }))] });

    expect(http.inFlight()).toBe(0);

    const slow = call(http.port, 'POST', '/slow', http.token, 5000, {});

    await until(() => (http.inFlight() === 1 ? true : null));
    release();
    expect((await slow)?.status).toBe(200);
    await until(() => (http.inFlight() === 0 ? true : null));

    http.hold('The server is restarting onto a new build; try again in a few seconds.');

    const refused = await call(http.port, 'POST', '/fast', http.token, 5000, {});

    expect(refused?.status).toBe(503);
    expect(JSON.parse(refused!.body)).toEqual({ error: 'The server is restarting onto a new build; try again in a few seconds.' });
    // A page waits this long before it sends the command again.
    expect((await fetch(`http://127.0.0.1:${http.port}/fast`, { method: 'POST', headers: { Authorization: `Bearer ${http.token}`, 'Content-Type': 'application/json' }, body: '{}' })).headers.get('retry-after')).toBe('2');
    expect(http.inFlight()).toBe(0);
    expect((await call(http.port, 'GET', '/server', null, 2000))?.status).toBe(200);
  });

  it('takes a restart or a stop while held, since each asks for the handover itself', async () => {
    const onShutdown = vi.fn();

    http = await listenHttp({ identity, onShutdown, onRestart: () => ({ status: 409, body: { error: 'No server bundle is installed.' } }) });
    http.hold('The server is restarting onto a new build; try again in a few seconds.');

    const restart = await call(http.port, 'POST', '/restart', http.token, 5000, {});

    expect([restart?.status, JSON.parse(restart!.body)]).toEqual([409, { error: 'No server bundle is installed.' }]);
    expect(await call(http.port, 'POST', '/shutdown', http.token)).toEqual({ status: 200, body: '{"stopping":true}' });
    expect(onShutdown).toHaveBeenCalledTimes(1);
    expect((await call(http.port, 'POST', '/nothing', http.token, 5000, {}))?.status).toBe(503);
  });

  it('answers a POST whose operation the paused server refused as it answers a held one, and any other failure 500', async () => {
    http = await listenHttp({ identity, onShutdown: () => {}, routes: [handleRoute(controlRoute('/paused'), () => Promise.reject(new Paused())), handleRoute(controlRoute('/broken'), () => Promise.reject(new Error('disk full')))] });

    const paused = await fetch(`http://127.0.0.1:${http.port}/paused`, { method: 'POST', headers: { Authorization: `Bearer ${http.token}`, 'Content-Type': 'application/json' }, body: '{}' });

    expect(paused.status).toBe(503);
    expect(paused.headers.get('retry-after')).toBe('2');
    expect(await paused.json()).toEqual({ error: 'The server is restarting onto a new build; try again in a few seconds.' });

    const broken = await call(http.port, 'POST', '/broken', http.token, 5000, {});

    expect(broken?.status).toBe(500);
    expect(JSON.parse(broken!.body)).toEqual({ error: 'Error: disk full' });
  });
});
