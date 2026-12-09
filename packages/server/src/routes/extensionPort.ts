import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { loopbackPath } from '@switchboard/shared/routes/extensionRoutes';
import { answerExtension } from './extension.js';
import type { ExtensionRouteHandler } from './extension.js';

export interface ExtensionPort {
  port: number;
  close(): Promise<void>;
}

/**
 * Extension port, serving each extension route at `/<name>` (packages/shared/src/routes/extensionRoutes.ts). A
 * browser extension cannot read `server.json`, so the port is fixed. It sends no CORS headers, so web pages cannot read it, and it refuses a Host
 * other than the loopback address, against DNS rebinding.
 */
export function listenExtension(port: number, handlers: readonly ExtensionRouteHandler[]): Promise<ExtensionPort> {
  const routes = new Map(handlers.map((handler) => [loopbackPath(handler.route), handler]));
  const httpServer: Server = createServer((request, response) => {
    const listening = (httpServer.address() as { port: number }).port;
    const hosts = new Set([`127.0.0.1:${listening}`, `localhost:${listening}`]);
    // Split rather than parse, because `new URL` throws on a target such as `//[`, which would end the server.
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

  httpServer.on('upgrade', (_request, socket) => socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n'));

  return new Promise((resolve, reject) => {
    httpServer.once('error', reject);
    httpServer.listen(port, '127.0.0.1', () => {
      resolve({
        port: (httpServer.address() as { port: number }).port,
        close: () =>
          new Promise<void>((done) => {
            httpServer.close(() => done());
            httpServer.closeAllConnections();
          }),
      });
    });
  });
}
