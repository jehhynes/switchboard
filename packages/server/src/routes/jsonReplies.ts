import type { IncomingMessage, ServerResponse } from 'node:http';
import { gzipSync } from 'node:zlib';
import { Paused } from '../activity.js';

/** The least JSON body sent gzipped to a client that takes it. */
const GZIP_MIN_BYTES = 1024;
/** How long a page waits before it sends a `POST` the server held during a restart again. */
const RETRY_AFTER_S = 2;
const BODY_LIMIT = 1024 * 1024;

/** The JSON body of a request; an empty body is `{}` when `emptyOk`. */
export function readJson(request: IncomingMessage, emptyOk = false): Promise<unknown> {
  return new Promise((resolve, reject) => {
    let text = '';

    request.setEncoding('utf8');
    request.on('data', (chunk: string) => {
      text += chunk;

      if (text.length > BODY_LIMIT) {
        reject(new Error('body too large'));
        request.destroy();
      }
    });
    request.on('end', () => {
      try {
        resolve(emptyOk && text === '' ? {} : JSON.parse(text));
      } catch {
        reject(new Error('body is not JSON'));
      }
    });
    request.on('error', reject);
  });
}

export function json(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(body));
}

/** A query as a route's input: each parameter's first value, as `URLSearchParams.get` and the router's own page key read it. */
export function queryOf(params: URLSearchParams): Record<string, string> {
  return Object.fromEntries([...new Set(params.keys())].map((name) => [name, params.get(name)!]));
}

/** The 503 a client retries, for a `POST` while the server hands over or stops. */
export function refuseHeld(response: ServerResponse, reason: string): void {
  response.writeHead(503, { 'Content-Type': 'application/json', 'Retry-After': String(RETRY_AFTER_S) });
  response.end(JSON.stringify({ error: reason }));
}

/** A `POST` handler's failure: 503, as a held request's, for an operation refused while the server is paused for a restart; 500 otherwise. */
export function failed(response: ServerResponse, error: unknown): void {
  if (error instanceof Paused) {
    refuseHeld(response, error.message);
  } else {
    json(response, 500, { error: String(error) });
  }
}

/** Whether an `Accept-Encoding` header takes gzip: it names gzip (or x-gzip) without `q=0`. */
export function takesGzip(header: string | undefined): boolean {
  return (header ?? '').split(',').some((item) => {
    const [coding, ...params] = item.split(';').map((part) => part.replace(/\s/g, '').toLowerCase());
    const q = params.find((param) => param.startsWith('q='));

    return (coding === 'gzip' || coding === 'x-gzip') && (q === undefined || Number(q.slice(2)) > 0);
  });
}

/** A JSON answer gzipped when the client takes gzip and it is large enough to gain, with its `ETag`, and 304 for a matching `If-None-Match`. */
export function jsonCompressed(request: IncomingMessage, response: ServerResponse, reply: { status: number; body: unknown; etag?: string; noStore?: true }): void {
  const text = JSON.stringify(reply.body);
  const gzip = text.length >= GZIP_MIN_BYTES && takesGzip(request.headers['accept-encoding']);
  // A strong ETag names one set of bytes, so the gzipped answer has its own.
  const etag = reply.etag === undefined ? {} : { ETag: `"${reply.etag}${gzip ? '-gzip' : ''}"` };

  if (etag.ETag !== undefined && reply.status === 200 && request.headers['if-none-match'] === etag.ETag) {
    response.writeHead(304, { ...etag, 'Cache-Control': 'no-cache', Vary: 'Accept-Encoding' });
    response.end();
    return;
  }

  response.writeHead(reply.status, { 'Content-Type': 'application/json', 'Cache-Control': reply.noStore === true ? 'no-store' : 'no-cache', Vary: 'Accept-Encoding', ...etag, ...(gzip ? { 'Content-Encoding': 'gzip' } : {}) });
  response.end(gzip ? gzipSync(text) : text);
}

