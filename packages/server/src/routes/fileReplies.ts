// How the router sends files: a file route's and an artifact route's answers and the page's own files, each file's bytes under its media type and
// its headers, never JSON.
import { createHash } from 'node:crypto';
import { closeSync, createReadStream } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { pipeline } from 'node:stream';
import type { FileRoute } from '@volant/shared/routes/route';
import { openFileSync } from '../files/openFile.js';
import type { OpenedFd } from '../files/openFile.js';
import { ARTIFACT_CSP } from '../files/artifactFiles.js';
import { BROWSER_EXTENSION_ID } from '@volant/shared/folders/serverRecord';
import { PAGE_CSP } from '../access/pageAccess.js';
import { json, takesGzip } from './jsonReplies.js';
import { NO_ARTIFACT } from './commandResult.js';

/** A file a file route answers with: its bytes, or a file opened for it, streamed from its start and no further than `size`. */
export type ServedFile = { mime: string; bytes: Buffer } | { mime: string; handle: FileHandle; size: number };

/**
 * An artifact's file, or a file an artifact uses, as the server found it: its real path, its media type and whether it goes out under the sandbox,
 * and with `fd` the file opened, to be read no further than its checked `size`; without, the router opens `path` while it still names that file.
 */
export interface ArtifactFile {
  path: string;
  mime: string;
  sandboxed: boolean;
  fd?: number;
  size?: number;
}

/** An opened file's descriptor and size, as a route streams it. */
function openedSize(opened: OpenedFd | null): { fd: number; size: number } | null {
  return opened === null ? null : { fd: opened.fd, size: Number(opened.info.size) };
}

/**
 * A file route's answer, under its media type, inline, and under the artifacts' sandbox when its route sandboxes every file or it
 * is an SVG, so an SVG's scripts run with an opaque origin. A file opened for it is read from that handle, no further than its checked size.
 * Never cached, but for one with an `ETag`: the browser keeps it and asks again each time, and gets 304 while `asked`, the request's
 * `If-None-Match`, names that `ETag`.
 */
export function sendFile(response: ServerResponse, route: FileRoute<unknown>, file: ServedFile, cache?: { etag: string; asked: string | undefined }): void {
  const size = 'bytes' in file ? file.bytes.length : file.size;
  const sandboxed = route.sandbox === 'every file' || file.mime === 'image/svg+xml';
  const cached = cache === undefined ? { 'Cache-Control': 'no-store' } : { 'Cache-Control': 'private, no-cache', ETag: cache.etag };

  // A client gone while the file opened: piping into its closed response would throw and leave the handle open.
  if (response.destroyed) {
    if ('handle' in file) {
      void file.handle.close();
    }

    return;
  }

  if (cache !== undefined && cache.asked === cache.etag) {
    response.writeHead(304, cached);
    response.end();

    if ('handle' in file) {
      void file.handle.close();
    }

    return;
  }

  response.writeHead(200, { 'Content-Type': file.mime, 'Content-Length': size, ...cached, 'Content-Disposition': 'inline', 'X-Content-Type-Options': 'nosniff', ...(sandboxed ? { 'Content-Security-Policy': ARTIFACT_CSP } : {}) });

  if ('bytes' in file) {
    response.end(file.bytes);
  } else {
    pipeline(file.handle.createReadStream({ start: 0, end: Math.max(0, size - 1) }), response, () => {});
  }
}

/** Who asked for an artifact's file: the request's `Origin`, and the address of its page key's files, `<origin><route path><key>/`. */
export interface ArtifactRequest {
  origin: string | undefined;
  files: string;
}

/**
 * An artifact route's answer, under its media type and, for an HTML page, an SVG or an unknown type, the artifacts' sandbox with a
 * `connect-src` of its page key's files; `NO_ARTIFACT` for none. An external artifact's file comes open, checked as the file listed; a folder's
 * is opened here only while its checked real path still names it. Either is read from that handle, at most its checked size.
 *
 * A sandboxed page has the opaque origin `null`, and the browser fetches its fonts and its scripts' `fetch()` in CORS mode, so they need
 * `Access-Control-Allow-Origin: null`. It goes only to a request whose `Origin` is `null`, never with credentials, which this route does not
 * read anyway: the page key in the path, which only the page and its frames hold, and where its page signed in still gate every read. No other
 * route sends it, so a sandboxed page reads no other answer of the server, and its `connect-src` reaches no other address.
 */
export function sendArtifact(response: ServerResponse, file: ArtifactFile | null, asked: ArtifactRequest): void {
  const opened = file === null ? null : file.fd !== undefined ? { fd: file.fd, size: file.size! } : openedSize(openFileSync(file.path));

  if (file === null || opened === null) {
    response.writeHead(NO_ARTIFACT.status, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(NO_ARTIFACT.body));
    return;
  }

  response.writeHead(200, {
    'Content-Type': file.mime,
    'Cache-Control': 'no-cache',
    Vary: 'Origin',
    ...(file.sandboxed ? { 'Content-Security-Policy': `${ARTIFACT_CSP}; connect-src ${asked.files}` } : {}),
    ...(asked.origin === 'null' ? { 'Access-Control-Allow-Origin': 'null' } : {}),
  });

  if (!(opened.size > 0)) {
    closeSync(opened.fd);
    response.end();
    return;
  }

  pipeline(createReadStream('', { fd: opened.fd, start: 0, end: opened.size - 1 }), response, () => {});
}

/** A file of the web page itself, as `PageRoutes.asset` finds it. */
export interface PageAsset {
  mime: string;
  body: Buffer | string;
  /** Never changes under its name, as the diff viewer's under its build, so the browser keeps it. */
  immutable?: boolean;
  gzip?: Buffer;
}

/**
 * Sends a file of the page under the page's own headers: 404 for none. `index.html` carries the server's build, so the page can tell when a
 * restarted server serves another page, and an `ETag` the browser asks with; `framed` lets the browser extension frame the page.
 */
export function sendPageAsset(request: IncomingMessage, response: ServerResponse, name: string, asset: PageAsset | null, build: string, framed: boolean): void {
  if (asset === null) {
    json(response, 404, { error: 'not found' });
    return;
  }

  const gzip = asset.gzip !== undefined && takesGzip(request.headers['accept-encoding']);
  const body = name === 'index.html' ? String(asset.body).replaceAll('{{build}}', build) : asset.body;
  const csp = framed ? PAGE_CSP.replace("frame-ancestors 'none'", `frame-ancestors chrome-extension://${BROWSER_EXTENSION_ID}`) : PAGE_CSP;
  // A 304 keeps the browser's cached CSP, so the validator must change with the framing policy too.
  const etag = name === 'index.html' ? { ETag: `"${createHash('sha256').update(body).update(csp).digest('base64url').slice(0, 22)}"` } : {};

  if (etag.ETag !== undefined && request.headers['if-none-match'] === etag.ETag) {
    response.writeHead(304, { ...etag, 'Cache-Control': 'no-cache' });
    response.end();
    return;
  }

  response.writeHead(200, {
    'Content-Type': asset.mime,
    'Cache-Control': asset.immutable === true ? 'private, max-age=31536000, immutable' : 'no-cache',
    'X-Frame-Options': 'DENY',
    'Content-Security-Policy': csp,
    ...(asset.gzip === undefined ? {} : { Vary: 'Accept-Encoding' }),
    ...(gzip ? { 'Content-Encoding': 'gzip' } : {}),
    ...etag,
  });
  response.end(gzip ? asset.gzip : body);
}
