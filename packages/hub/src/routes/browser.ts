import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { loopbackPath } from '@switchboard/core';
import { answerExtension } from './extension.js';
import type { ExtensionRouteHandler } from './extension.js';

export interface BrowserServer {
  port: number;
  close(): Promise<void>;
}

/**
 * Loopback endpoint for the browser extension, serving each extension route at `/<name>` (packages/core/src/routes/extensionRoutes.ts). A
 * browser extension cannot read `hub.json`, so the port is fixed. It sends no CORS headers, so web pages cannot read it, and it refuses a Host
 * other than the loopback address, against DNS rebinding.
 */
export function listenBrowser(port: number, handlers: readonly ExtensionRouteHandler[]): Promise<BrowserServer> {
  const routes = new Map(handlers.map((handler) => [loopbackPath(handler.route), handler]));
  const server: Server = createServer((request, response) => {
    const listening = (server.address() as { port: number }).port;
    const hosts = new Set([`127.0.0.1:${listening}`, `localhost:${listening}`]);
    // Split rather than parse, because `new URL` throws on a target such as `//[`, which would end the hub.
    const [path = '', query = ''] = (request.url ?? '').split('?');
    const reply = (status: number, body: unknown) => {
      response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      response.end(JSON.stringify(body));
    };
    const handler = routes.get(path);

    if (!hosts.has(request.headers.host ?? '')) {
      reply(403, { error: 'forbidden host' });
    } else if (handler === undefined) {
      reply(404, { error: 'not found' });
    } else {
      answerExtension(handler, request, new URLSearchParams(query), { loopback: true }).then(
        ({ status, body }) => reply(status, body),
        (error: unknown) => reply(500, { error: String(error) }),
      );
    }
  });

  server.on('upgrade', (_request, socket) => socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'));

  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      resolve({
        port: (server.address() as { port: number }).port,
        close: () =>
          new Promise<void>((done) => {
            server.close(() => done());
            server.closeAllConnections();
          }),
      });
    });
  });
}
