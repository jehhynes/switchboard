import type { IncomingMessage, ServerResponse } from 'node:http';
import { REFUSAL } from '@switchboard/shared/routes/route';
import type { LogLevel } from '@switchboard/domain/contract/log';
import type { UploadRoute } from '@switchboard/shared/routes/route';
import { failed, json, queryOf } from './jsonReplies.js';
import type { RefusalBody, Reply, RouteContext } from './routeHandler.js';

/** A byte count in whole megabytes, as a refusal of a file's size says it. */
const megabytes = (bytes: number): number => Math.floor(bytes / (1024 * 1024));

/** Where an upload came from, as its log line names it. */
export type UploadPlace = 'local' | 'remote' | 'unknown';

/** Logs an upload's outcome, a status or `request error`, naming neither the file nor the sign-in. */
export type UploadLog = (outcome: string, place: UploadPlace, bytes: number) => void;

/** The log of one upload request to `route`. */
export function uploadLog(request: IncomingMessage, url: URL, route: UploadRoute<unknown, unknown>, log?: (line: string, level?: LogLevel) => void): UploadLog {
  return (outcome, place, bytes) => {
    const from = place === 'remote' ? 'a paired device' : place === 'local' ? 'this computer' : 'an unknown page';
    const retry = url.searchParams.get('retry') === '1' ? ', a retry' : '';
    const size = bytes > route.maxBytes ? `over ${megabytes(route.maxBytes)} MB` : `${Math.ceil(bytes / 1024)} KB`;
    const declared = request.headers['content-length'];
    const mismatch = outcome === '200' && declared !== undefined && Number(declared) !== bytes;

    log?.(outcome === '200'
      ? `page: received an upload of ${size} from ${from}${retry}${mismatch ? `, though it declared ${declared} bytes` : ''}`
      : `page: refused an upload from ${from}${retry} (${outcome})${bytes > 0 ? ` after ${size}` : ''}`, outcome === '200' && !mismatch ? 'debug' : 'warn');
  };
}

/** A signed-in page's upload request the router let through to its declared route. */
export interface Upload {
  request: IncomingMessage;
  response: ServerResponse;
  url: URL;
  route: UploadRoute<unknown, unknown>;
  answer(query: unknown, context: RouteContext, bytes: Buffer): Reply | Promise<Reply>;
  /** The caller as the router learned it. */
  context: RouteContext;
  /** Why the caller is refused before the body is read; null to read it. */
  refused: RefusalBody | null;
  /** Why the page key is refused once the body is read; null for the caller's own open page. */
  keyRefusal(): RefusalBody | null;
  /** Whether remote access still allows the caller once the body is read. */
  stillAllowed(): boolean;
  log: UploadLog;
}

/**
 * Receives a declared upload: a file's bytes as the body, from the page's own origin, for a page key of this sign-in's own stream, at most the
 * route's limit, with or without its length.
 */
export function receiveUpload({ request, response, url, route, answer, context, refused, keyRefusal, stillAllowed, log }: Upload): void {
  const length = request.headers['content-length'] === undefined ? null : Number(request.headers['content-length']);
  const place = context.remote ? 'remote' : 'local';
  const tooLarge = `${url.searchParams.get('name') || 'The file'} is larger than ${megabytes(route.maxBytes)} MB.`;
  const refuse = (status: number, body: RefusalBody, bytes = 0): void => {
    log(String(status), place, bytes);
    json(response, status, body);
  };
  // The body is not read, so the connection closes rather than wait for it.
  const refuseUnread = (status: number, body: RefusalBody): void => {
    response.setHeader('Connection', 'close');
    refuse(status, body);
  };

  if (refused !== null) {
    refuseUnread(403, refused);
  } else if (length !== null && (!Number.isSafeInteger(length) || length < 0)) {
    refuseUnread(400, { error: 'The file length is invalid.', code: REFUSAL.invalidInput });
  } else if (length !== null && length > route.maxBytes) {
    refuseUnread(413, { error: tooLarge });
  } else {
    const chunks: Buffer[] = [];
    let size = 0;

    request.on('data', (chunk: Buffer) => {
      size = Math.min(route.maxBytes + 1, size + chunk.length);

      if (size <= route.maxBytes) {
        chunks.push(chunk);
      } else {
        chunks.length = 0;
      }
    });
    request.on('end', () => {
      const now = keyRefusal();

      if (!stillAllowed()) {
        refuse(403, { error: 'Remote access no longer allows this device.', code: REFUSAL.device }, size);
      } else if (now !== null) {
        refuse(403, now, size);
      } else if (size > route.maxBytes) {
        refuse(413, { error: tooLarge }, size);
      } else {
        Promise.resolve(answer(queryOf(url.searchParams), context, Buffer.concat(chunks))).then(
          (reply) => {
            log(String(reply.status), place, size);
            json(response, reply.status, reply.body);
          },
          (error: unknown) => {
            log('500', place, size);
            failed(response, error);
          },
        );
      }
    });
    request.on('error', () => {
      log('request error', place, size);
      response.destroy();
    });
  }
}
