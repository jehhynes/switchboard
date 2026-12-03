// How the router sends a file route's and an artifact route's answers: the file's bytes under its media type, never JSON.
import { closeSync, createReadStream } from 'node:fs';
import type { FileHandle } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import { pipeline } from 'node:stream';
import type { FileRoute } from '@switchboard/core/route';
import { openFileSync } from '@switchboard/core/openFile';
import type { OpenedFd } from '@switchboard/core/openFile';
import { ARTIFACT_CSP } from '../files/artifactFiles.js';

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

/** The 404 of an artifact route, for any name it does not serve, so a refusal tells nothing of why. */
export const NO_ARTIFACT = { status: 404, body: { error: 'No such artifact here.' } } as const;

/** An opened file's descriptor and size, as a route streams it. */
function openedSize(opened: OpenedFd | null): { fd: number; size: number } | null {
  return opened === null ? null : { fd: opened.fd, size: Number(opened.info.size) };
}

/**
 * A file route's answer, under its media type, inline, never cached, and under the artifacts' sandbox when its route sandboxes every file or it
 * is an SVG, so an SVG's scripts run with an opaque origin. A file opened for it is read from that handle, no further than its checked size.
 */
export function sendFile(response: ServerResponse, route: FileRoute<unknown>, file: ServedFile): void {
  const size = 'bytes' in file ? file.bytes.length : file.size;
  const sandboxed = route.sandbox === 'every file' || file.mime === 'image/svg+xml';

  response.writeHead(200, { 'Content-Type': file.mime, 'Content-Length': size, 'Cache-Control': 'no-store', 'Content-Disposition': 'inline', 'X-Content-Type-Options': 'nosniff', ...(sandboxed ? { 'Content-Security-Policy': ARTIFACT_CSP } : {}) });

  if ('bytes' in file) {
    response.end(file.bytes);
  } else {
    pipeline(file.handle.createReadStream({ start: 0, end: Math.max(0, size - 1) }), response, () => {});
  }
}

/**
 * An artifact route's answer, under its media type and, for an HTML page, an SVG or an unknown type, the artifacts' sandbox; `NO_ARTIFACT` for
 * none. An external artifact's file comes open, checked as the file listed; a folder's is opened here only while its checked real path still
 * names it. Either is read from that handle, at most its checked size.
 */
export function sendArtifact(response: ServerResponse, file: ArtifactFile | null): void {
  const opened = file === null ? null : file.fd !== undefined ? { fd: file.fd, size: file.size! } : openedSize(openFileSync(file.path));

  if (file === null || opened === null) {
    response.writeHead(NO_ARTIFACT.status, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(NO_ARTIFACT.body));
    return;
  }

  response.writeHead(200, { 'Content-Type': file.mime, 'Cache-Control': 'no-cache', ...(file.sandboxed ? { 'Content-Security-Policy': ARTIFACT_CSP } : {}) });

  if (!(opened.size > 0)) {
    closeSync(opened.fd);
    response.end();
    return;
  }

  pipeline(createReadStream('', { fd: opened.fd, start: 0, end: opened.size - 1 }), response, () => {});
}
