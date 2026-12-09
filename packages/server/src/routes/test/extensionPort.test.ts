import { request } from 'node:http';
import { createServer } from 'node:net';
import { BOARD_TICKETS, IFRAME, SNOOZED } from '@switchboard/shared/routes/extensionRoutes';
import type { BoardTicket, IframeState } from '@switchboard/shared/routes/extensionRoutes';
import { afterEach, describe, expect, it } from 'vitest';
import { listenExtension } from '../extensionPort.js';
import type { ExtensionPort } from '../extensionPort.js';
import { handleExtensionRoute } from '../extension.js';
import type { ExtensionRouteHandler } from '../extension.js';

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

/** The declared extension routes over the reads a test gives, leaving out the iframe check when it gives none. */
function routes(given: { snoozed?: () => string[]; cards?: () => BoardTicket[]; iframe?: () => Promise<IframeState> }): ExtensionRouteHandler[] {
  const { snoozed = () => [], cards = () => [], iframe } = given;

  return [
    handleExtensionRoute(SNOOZED, async () => ({ status: 200, body: { urls: snoozed() } })),
    handleExtensionRoute(BOARD_TICKETS, async () => ({ status: 200, body: { cards: cards() } })),
    ...(iframe === undefined ? [] : [handleExtensionRoute(IFRAME, async () => ({ status: 200, body: await iframe() }))]),
  ];
}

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
      { url: 'https://github.com/o/r/issues/1', playbook: 'dev:review-pr', group: 'blocked', snoozed: false, links: ['https://github.com/o/r/pull/3'], mark: null, stripe: null, workItemId: null },
      { url: 'https://github.com/o/r/issues/2', playbook: null, group: 'unstarted', snoozed: true, links: [], mark: null, stripe: null, workItemId: null },
    ];

    httpServer = await listenExtension(0, routes({ cards: () => cards }));

    const first = await get(httpServer.port, '/cards');

    expect(first.status).toBe(200);
    expect(JSON.parse(first.body)).toEqual({
      cards: [
        { url: 'https://github.com/o/r/issues/1', playbook: 'dev:review-pr', group: 'blocked', snoozed: false, links: ['https://github.com/o/r/pull/3'], mark: null, stripe: null, workItemId: null },
        { url: 'https://github.com/o/r/issues/2', playbook: null, group: 'unstarted', snoozed: true, links: [], mark: null, stripe: null, workItemId: null },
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

  it('rejects when the port is taken', async () => {
    const holder = createServer();

    await new Promise<void>((done) => holder.listen(0, '127.0.0.1', done));

    const port = (holder.address() as { port: number }).port;

    await expect(listenExtension(port, routes({}))).rejects.toThrow(/EADDRINUSE/);
    await new Promise((done) => holder.close(done));
  });
});
