import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { createServer as createHttpServer, request } from 'node:http';
import type { Server as HttpServer } from 'node:http';
import { createServer } from 'node:net';
import { serverRecordPath, switchboardFolderOf } from '@switchboard/core/folders/paths';
import { parseServerRecord } from '@switchboard/shared/folders/serverRecord';
import type { BoardTicket } from '@switchboard/shared/routes/extensionRoutes';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findServer } from '../discover.js';
import { buildOf } from '../../install/bundle.js';
import { call } from '../http.js';
import { holdServerLock, releaseServerLock } from '../serverLock.js';
import { PageAccess } from '../../access/pageAccess.js';
import { handoverPath, writeHandover } from '../restart.js';
import { runServer } from '../serve.js';
import { readStopped } from '../supervise.js';
import type { ServerApp, ServeResult, ServeOptions, Served } from '../serve.js';
import { openStream, tempHome, until } from '../../test/helpers.js';
import { migrated } from '../../test/migrated.js';

export let home: string;
export let remove: () => void;
export const running: Served[] = [];
/** Servers a test started, closed after it. */
export const servers: HttpServer[] = [];

/** Gives each test of the calling file a new home, and stops the servers it started. A test file calls it, so a worker without isolation runs it per file. */
export function useServeHome(): void {
  beforeEach(() => {
    ({ home, remove } = tempHome());
  });

  afterEach(async () => {
    for (const served of running.splice(0)) {
      await served.stop('test ended');
    }

    for (const httpServer of servers.splice(0)) {
      httpServer.closeAllConnections();
      await new Promise((done) => httpServer.close(done));
    }

    remove();
  });
}

/** An app with the web page, whose one page key is `key-1`. */
export function pageApp(overrides: Partial<ServerApp> = {}): ServerApp {
  return {
    busy: () => false,
    page: { access: new PageAccess(migrated.open().access), asset: () => null, opened: () => 'key-1', isPage: (key) => key === 'key-1', scopes: { isPage: (key) => key === 'key-1', scope: () => null, storedSession: () => null } },
    conversation: (_key, write) => {
      write('event: hello\ndata: {}\n\n');
      return { close: () => {} };
    },
    close: () => {},
    ...overrides,
  };
}

/** Signs in to the server's page with a one-time link and opens a page's conversation stream with the cookie. */
export async function openPageStream(record: { port: number; token: string }): Promise<{ close(): void } | null> {
  const link = new URL(JSON.parse((await call(record.port, 'POST', '/page/link', record.token))!.body).url);
  const signIn = await new Promise<string>((resolve) => request({ host: '127.0.0.1', port: record.port, path: `${link.pathname}${link.search}` }, (response) => (response.resume(), resolve(String(response.headers['set-cookie']).split(';')[0]!))).end());

  return openStream(record.port, '/v1/conversation/events?page=1', { Cookie: signIn });
}

export async function serve(options: Partial<ServeOptions> = {}): Promise<ServeResult> {
  const result = await runServer({ home, version: '0.1.0', build: 'b1', configDir: 'C:/cfg', log: () => {}, exit: vi.fn(), ...options });

  if ('served' in result) {
    running.push(result.served);
  }

  return result;
}

export function served(result: ServeResult): Served {
  if (!('served' in result)) {
    throw new Error('expected a served server');
  }

  return result.served;
}

/** A record of a server that no longer answers: its port is this test's server, which answers as something other than a server. */
export async function writeStale(): Promise<void> {
  const other = createHttpServer((_request, response) => response.writeHead(404).end('not a server'));

  await new Promise<void>((done) => other.listen(0, '127.0.0.1', done));
  servers.push(other);
  mkdirSync(switchboardFolderOf(home), { recursive: true });
  writeFileSync(
    serverRecordPath(home),
    JSON.stringify({ protocol: 1, version: '0.0.1', build: 'old', port: (other.address() as { port: number }).port, token: 'stale', pid: 1, startedAt: '2026-01-01T00:00:00.000Z' }),
  );
}

export function recordOnDisk() {
  try {
    return parseServerRecord(readFileSync(serverRecordPath(home), 'utf8'));
  } catch {
    return null;
  }
}
