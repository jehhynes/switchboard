import { request } from 'node:http';
import { createServer } from 'node:net';
import { BOARD_TICKETS, IFRAME, SNOOZE, SNOOZED, UNSNOOZE } from '@switchboard/core';
import type { BoardTicket, IframeState } from '@switchboard/core';
import { afterEach, describe, expect, it } from 'vitest';
import { listenExtension } from '../extensionPort.js';
import type { ExtensionPort } from '../extensionPort.js';
import { handleExtensionRoute } from '../extension.js';
import type { ExtensionRouteHandler } from '../extension.js';
import type { RouteReply } from '../http.js';

let httpServer: ExtensionPort | null = null;

afterEach(async () => {
  await httpServer?.close();
  httpServer = null;
});

function get(port: number, path: string, host = `127.0.0.1:${port}`, method = 'GET'): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
  return new Promise((resolve, reject) => {
    const outbound = request({ host: '127.0.0.1', port, method, path, headers: { Host: host, Origin: 'https://evil.example' } }, (response) => {
      let body = '';

      response.setEncoding('utf8');
      response.on('data', (chunk: string) => (body += chunk));
      response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body }));
    });

    outbound.on('error', reject);
    outbound.end();
  });
}

type Done = RouteReply<{ done: true }>;

/** The declared extension routes over the reads and commands a test gives, leaving out a command or the iframe check it does not give. */
function routes(given: { snoozed?: () => string[]; cards?: () => BoardTicket[]; snooze?: (url: string, until: number | null) => Done; unsnooze?: (url: string) => Done; iframe?: () => Promise<IframeState> }): ExtensionRouteHandler[] {
  const { snoozed = () => [], cards = () => [], snooze, unsnooze, iframe } = given;

  return [
    handleExtensionRoute(SNOOZED, async () => ({ status: 200, body: { urls: snoozed() } })),
    handleExtensionRoute(BOARD_TICKETS, async () => ({ status: 200, body: { cards: cards() } })),
    ...(snooze === undefined ? [] : [handleExtensionRoute(SNOOZE, async ({ url, until }) => snooze(url, until))]),
    ...(unsnooze === undefined ? [] : [handleExtensionRoute(UNSNOOZE, async ({ url }) => unsnooze(url))]),
    ...(iframe === undefined ? [] : [handleExtensionRoute(IFRAME, async () => ({ status: 200, body: await iframe() }))]),
  ];
}

const DONE: Done = { status: 200, body: { done: true } };

describe('listenExtension', () => {
  it('vouches for the actual iframe page origins only, with no CORS and a refused rebound Host', async () => {
    httpServer = await listenExtension(0, routes({ iframe: async () => ({ enabled: true, origins: ['http://127.0.0.1:4000', 'http://localhost:4000'] }) }));
    const response = await get(httpServer.port, '/iframe');
    expect(JSON.parse(response.body)).toEqual({ enabled: true, origins: ['http://127.0.0.1:4000', 'http://localhost:4000'] });
    expect(response.headers['access-control-allow-origin']).toBeUndefined();
    expect((await get(httpServer.port, '/iframe', 'evil.test')).status).toBe(403);
    expect((await get(httpServer.port, '/v1/browser/iframe')).status).toBe(404);
    await httpServer.close(); httpServer = await listenExtension(0, routes({ iframe: () => Promise.reject(new Error('no page')) }));
    const failed = await get(httpServer.port, '/iframe');
    expect([failed.status, JSON.parse(failed.body)]).toEqual([500, { error: 'Error: no page' }]);
  });
  it('lists the snoozed URLs on each request, with no CORS header', async () => {
    let urls = ['https://github.com/o/r/issues/1'];

    httpServer = await listenExtension(0, routes({ snoozed: () => urls }));

    const first = await get(httpServer.port, '/snoozed');

    expect(first.status).toBe(200);
    expect(JSON.parse(first.body)).toEqual({ urls: ['https://github.com/o/r/issues/1'] });
    expect(first.headers['access-control-allow-origin']).toBeUndefined();
    expect(first.headers['cache-control']).toBe('no-store');

    urls = [];
    expect(JSON.parse((await get(httpServer.port, '/snoozed', `localhost:${httpServer.port}`)).body)).toEqual({ urls: [] });
  });

  it('lists the cards on each request, with no CORS header', async () => {
    let cards: BoardTicket[] = [
      { url: 'https://github.com/o/r/issues/1', playbook: 'dev:review-pr', group: 'blocked', snoozed: false, links: ['https://github.com/o/r/pull/3'] },
      { url: 'https://github.com/o/r/issues/2', playbook: null, group: 'unstarted', snoozed: true, links: [] },
    ];

    httpServer = await listenExtension(0, routes({ cards: () => cards }));

    const first = await get(httpServer.port, '/cards');

    expect(first.status).toBe(200);
    expect(JSON.parse(first.body)).toEqual({
      cards: [
        { url: 'https://github.com/o/r/issues/1', playbook: 'dev:review-pr', group: 'blocked', snoozed: false, links: ['https://github.com/o/r/pull/3'] },
        { url: 'https://github.com/o/r/issues/2', playbook: null, group: 'unstarted', snoozed: true, links: [] },
      ],
    });
    expect(first.headers['access-control-allow-origin']).toBeUndefined();
    expect(first.headers['cache-control']).toBe('no-store');

    cards = [];
    expect(JSON.parse((await get(httpServer.port, '/cards?x=1', `localhost:${httpServer.port}`)).body)).toEqual({ cards: [] });
    expect((await get(httpServer.port, '/cards', `rebound.example:${httpServer.port}`)).status).toBe(403);
    expect((await get(httpServer.port, '/cards', undefined, 'POST')).status).toBe(404);
  });


  it('refuses another Host, another path and another method', async () => {
    httpServer = await listenExtension(0, routes({ snoozed: () => ['https://github.com/o/r/issues/1'] }));

    expect((await get(httpServer.port, '/snoozed', `rebound.example:${httpServer.port}`)).status).toBe(403);
    expect((await get(httpServer.port, '/snoozed', '127.0.0.1:1')).status).toBe(403);
    expect((await get(httpServer.port, '/status')).status).toBe(404);
    expect((await get(httpServer.port, '/snoozed', undefined, 'POST')).status).toBe(404);
    expect((await get(httpServer.port, '//[')).status).toBe(404);
    expect((await get(httpServer.port, '//[', 'rebound.example')).status).toBe(403);
    expect((await get(httpServer.port, '/snoozed?x=1')).status).toBe(200);
  });

  describe('POST /snooze (PRD R66)', () => {
    const EXTENSION = 'chrome-extension://abcdefghijklmnop';
    const FIREFOX = 'moz-extension://0d6f1c2e-5a4b-4c3d-8e9f-1a2b3c4d5e6f';
    const JSON_TYPE = 'application/json';
    const ISSUE = 'https://github.com/o/r/issues/1';

    function post(port: number, body: string, headers: Record<string, string>, path = '/snooze'): Promise<{ status: number; headers: Record<string, unknown>; body: string }> {
      return new Promise((resolve, reject) => {
        const outbound = request({ host: '127.0.0.1', port, method: 'POST', path, headers: { Host: `127.0.0.1:${port}`, ...headers } }, (response) => {
          let text = '';

          response.setEncoding('utf8');
          response.on('data', (chunk: string) => (text += chunk));
          response.on('end', () => resolve({ status: response.statusCode ?? 0, headers: response.headers, body: text }));
        });

        outbound.on('error', reject);
        outbound.end(body);
      });
    }

    function snoozing(answer: (url: string, until: number | null) => Done) {
      const calls: [string, number | null][] = [];

      return { calls, snooze: (url: string, until: number | null) => (calls.push([url, until]), answer(url, until)) };
    }

    it('snoozes the ticket for an extension origin with a JSON body, with no CORS header', async () => {
      const fake = snoozing(() => DONE);

      httpServer = await listenExtension(0, routes({ snooze: fake.snooze }));

      const timed = await post(httpServer.port, JSON.stringify({ url: ISSUE, until: 1_800_000_000_000 }), { Origin: EXTENSION, 'Content-Type': JSON_TYPE });
      const indefinite = await post(httpServer.port, JSON.stringify({ url: ISSUE, until: null }), { Origin: EXTENSION, 'Content-Type': 'application/json; charset=utf-8' });

      expect([timed.status, JSON.parse(timed.body)]).toEqual([200, { done: true }]);
      expect(timed.headers['access-control-allow-origin']).toBeUndefined();
      expect(indefinite.status).toBe(200);
      expect((await post(httpServer.port, JSON.stringify({ url: ISSUE, until: 1 }), { Origin: FIREFOX, 'Content-Type': JSON_TYPE })).status).toBe(200);
      expect(fake.calls).toEqual([
        [ISSUE, 1_800_000_000_000],
        [ISSUE, null],
        [ISSUE, 1],
      ]);
    });

    it("answers the handler's refusal with its status", async () => {
      httpServer = await listenExtension(0, routes({ snooze: (url) => (url === ISSUE ? { status: 409, body: { error: 'The snooze time has passed.' } } : { status: 404, body: { error: `Switchboard has no ticket for ${url}.` } }) }));

      const unknown = await post(httpServer.port, JSON.stringify({ url: 'https://github.com/o/r/issues/2', until: null }), { Origin: EXTENSION, 'Content-Type': JSON_TYPE });
      const past = await post(httpServer.port, JSON.stringify({ url: ISSUE, until: 1 }), { Origin: EXTENSION, 'Content-Type': JSON_TYPE });

      expect([unknown.status, JSON.parse(unknown.body)]).toEqual([404, { error: 'Switchboard has no ticket for https://github.com/o/r/issues/2.' }]);
      expect([past.status, JSON.parse(past.body)]).toEqual([409, { error: 'The snooze time has passed.' }]);
    });

    it('refuses a web page origin, a missing origin, a form content type and another Host before snoozing', async () => {
      const fake = snoozing(() => DONE);
      const body = JSON.stringify({ url: ISSUE, until: null });

      httpServer = await listenExtension(0, routes({ snooze: fake.snooze }));

      expect((await post(httpServer.port, body, { Origin: 'https://github.com', 'Content-Type': JSON_TYPE })).status).toBe(403);
      expect((await post(httpServer.port, body, { Origin: 'null', 'Content-Type': JSON_TYPE })).status).toBe(403);
      expect((await post(httpServer.port, body, { Origin: 'moz-extension:', 'Content-Type': JSON_TYPE })).status).toBe(403);
      expect((await post(httpServer.port, body, { Origin: 'https://moz-extension.example', 'Content-Type': JSON_TYPE })).status).toBe(403);
      expect((await post(httpServer.port, body, { 'Content-Type': JSON_TYPE })).status).toBe(403);
      expect((await post(httpServer.port, body, { Origin: EXTENSION, 'Content-Type': 'text/plain;charset=UTF-8' })).status).toBe(415);
      expect((await post(httpServer.port, body, { Origin: EXTENSION, 'Content-Type': 'application/x-www-form-urlencoded' })).status).toBe(415);
      expect((await post(httpServer.port, body, { Origin: EXTENSION })).status).toBe(415);
      expect((await post(httpServer.port, body, { Origin: EXTENSION, 'Content-Type': JSON_TYPE, Host: `rebound.example:${httpServer.port}` })).status).toBe(403);
      expect(fake.calls).toEqual([]);
    });

    it('refuses a body without a URL or with a wake time that is not a number or null', async () => {
      const fake = snoozing(() => DONE);
      const headers = { Origin: EXTENSION, 'Content-Type': JSON_TYPE };

      httpServer = await listenExtension(0, routes({ snooze: fake.snooze }));

      for (const body of ['{', '[]', 'null', JSON.stringify({ until: null }), JSON.stringify({ url: '', until: null }), JSON.stringify({ url: ISSUE }), JSON.stringify({ url: ISSUE, until: 'tomorrow' }), `{"url":"${ISSUE}","until":1e999}`, JSON.stringify({ url: ISSUE, until: null, pad: 'x'.repeat(20_000) })]) {
        const reply = await post(httpServer.port, body, headers);

        expect([body.slice(0, 40), reply.status]).toEqual([body.slice(0, 40), 400]);
      }

      expect(fake.calls).toEqual([]);
    });

    it('serves no snooze route when the server gives no snooze handler', async () => {
      httpServer = await listenExtension(0, routes({}));

      expect((await post(httpServer.port, JSON.stringify({ url: ISSUE, until: null }), { Origin: EXTENSION, 'Content-Type': JSON_TYPE })).status).toBe(404);
      expect((await post(httpServer.port, JSON.stringify({ url: ISSUE }), { Origin: EXTENSION, 'Content-Type': JSON_TYPE }, '/unsnooze')).status).toBe(404);
    });

    describe('POST /unsnooze', () => {
      function unsnoozing(answer: (url: string) => Done) {
        const calls: string[] = [];

        return { calls, unsnooze: (url: string) => (calls.push(url), answer(url)) };
      }

      it("ends the snooze for an extension origin, and answers the handler's refusal with its status", async () => {
        const fake = unsnoozing((url) => (url === ISSUE ? DONE : url.endsWith('/3') ? { status: 409, body: { error: 'Unknown ticket.' } } : { status: 404, body: { error: `Switchboard has no ticket for ${url}.` } }));
        const headers = { Origin: EXTENSION, 'Content-Type': JSON_TYPE };

        httpServer = await listenExtension(0, routes({ unsnooze: fake.unsnooze }));

        const done = await post(httpServer.port, JSON.stringify({ url: ISSUE }), headers, '/unsnooze');
        const unknown = await post(httpServer.port, JSON.stringify({ url: 'https://github.com/o/r/issues/2' }), headers, '/unsnooze');
        const refused = await post(httpServer.port, JSON.stringify({ url: 'https://github.com/o/r/issues/3' }), headers, '/unsnooze');

        expect([done.status, JSON.parse(done.body)]).toEqual([200, { done: true }]);
        expect(done.headers['access-control-allow-origin']).toBeUndefined();
        expect([unknown.status, JSON.parse(unknown.body)]).toEqual([404, { error: 'Switchboard has no ticket for https://github.com/o/r/issues/2.' }]);
        expect([refused.status, JSON.parse(refused.body)]).toEqual([409, { error: 'Unknown ticket.' }]);
        expect(fake.calls).toEqual([ISSUE, 'https://github.com/o/r/issues/2', 'https://github.com/o/r/issues/3']);
      });

      it('refuses a web page origin, a missing origin, a form content type and a body without a URL before unsnoozing', async () => {
        const fake = unsnoozing(() => DONE);
        const body = JSON.stringify({ url: ISSUE });

        httpServer = await listenExtension(0, routes({ unsnooze: fake.unsnooze }));

        expect((await post(httpServer.port, body, { Origin: 'https://github.com', 'Content-Type': JSON_TYPE }, '/unsnooze')).status).toBe(403);
        expect((await post(httpServer.port, body, { 'Content-Type': JSON_TYPE }, '/unsnooze')).status).toBe(403);
        expect((await post(httpServer.port, body, { Origin: EXTENSION, 'Content-Type': 'text/plain;charset=UTF-8' }, '/unsnooze')).status).toBe(415);

        for (const bad of ['{', '[]', 'null', JSON.stringify({ url: '' }), JSON.stringify({ url: 7 }), JSON.stringify({ url: ISSUE, pad: 'x'.repeat(20_000) })]) {
          const reply = await post(httpServer.port, bad, { Origin: EXTENSION, 'Content-Type': JSON_TYPE }, '/unsnooze');

          expect([bad.slice(0, 40), reply.status]).toEqual([bad.slice(0, 40), 400]);
        }

        expect(fake.calls).toEqual([]);
      });
    });
  });

  it('rejects when the port is taken', async () => {
    const holder = createServer();

    await new Promise<void>((done) => holder.listen(0, '127.0.0.1', done));

    const port = (holder.address() as { port: number }).port;

    await expect(listenExtension(port, routes({}))).rejects.toThrow(/EADDRINUSE/);
    await new Promise((done) => holder.close(done));
  });
});
