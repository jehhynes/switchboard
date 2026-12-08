import type { IncomingMessage, ServerResponse } from 'node:http';
import { REFUSAL } from '@switchboard/core';
import type { Route } from '@switchboard/core';
import type { ArtifactRoute, ControlRoute, DownloadRoute, FileRoute, PublicReadRoute, RefusalCode, StreamRoute, UploadRoute } from '@switchboard/core/route';
import type { PageOrigin } from '../access/pageAccess.js';
import type { Why } from './commandResult.js';
import { NO_ARTIFACT } from './commandResult.js';
import type { ArtifactFile, ServedFile } from './fileReplies.js';

export interface Reply {
  status: number;
  body: unknown;
  /** A `GET` answer's `ETag`, so the page's next read of an unchanged answer gets 304. */
  etag?: string;
  /** A file route's answer: the file under its media type, sent in place of `body`. */
  file?: ServedFile;
  /** An artifact route's answer: the artifact's file, sent in place of `body`. */
  artifact?: ArtifactFile;
  /** A download route's bytes, sent as an attachment. */
  download?: Buffer;
  /** Sent with `Cache-Control: no-store`, so the browser keeps no copy, as of a log that holds local paths. */
  noStore?: true;
}

/**
 * What the router learned of a declared route's caller, never from its body: the page key it owns and whether it came through a remote host. A
 * route that names no page key, and a control-port route, get an empty key.
 */
export interface RouteContext {
  key: string;
  remote: boolean;
  /** The checked origin and sign-in for a download or a read with an optional cookie. */
  page?: { origin: string; signedIn: boolean };
}

/** The statuses a route handler refuses with: any but 200, so only a body of the route's declared response answers 200. */
export type RefusalStatus = 400 | 403 | 404 | 409 | 500 | 503;

/**
 * A refusal's body: why, with the refusal's code when it has one, and any detail the page reads beside it, such as a change route's `stale`, or
 * each error of a settings draft.
 */
export type RefusalBody = { error: string; code?: RefusalCode; [detail: string]: unknown } | { errors: string[] };

/** A route handler's refusal, which carries no `ETag` and no file. */
export type Refusal = { status: RefusalStatus; body: RefusalBody; etag?: never; file?: never; artifact?: never };

/** A route handler's answer: the route's declared response with 200, and for a `GET` its `ETag`, or a refusal. */
export type RouteReply<O> = { status: 200; body: O; etag?: string; noStore?: true } | Refusal;

/** A command's answer: done, or 409 with why not. */
export function doneOr(why: Why): RouteReply<{ done: true }> {
  return why === null ? { status: 200, body: { done: true } } : { status: 409, body: typeof why === 'string' ? { error: why } : why };
}

/** A file route handler's answer: the file under its media type, or a refusal. */
export type FileReply = { status: 200; body: null; file: ServedFile } | Refusal;

export type DownloadReply = { status: 200; body: null; download: Buffer } | Refusal;

/** A route handler's answer to `R`. */
export type ReplyTo<R> = R extends Route<infer _, infer O> ? RouteReply<O> : R extends UploadRoute<infer _, infer O> ? RouteReply<O> : R extends ControlRoute<infer _, infer O> ? RouteReply<O> : never;
/** A declared route with the server's handler for its parsed input (architecture.md § Web page). */
export interface RouteHandler<A = Promise<Reply>> {
  route: Route<unknown, unknown> | FileRoute<unknown> | PublicReadRoute<unknown, unknown> | DownloadRoute<unknown> | UploadRoute<unknown, unknown> | ArtifactRoute | ControlRoute<unknown, unknown>;
  /**
   * Parses a body, or a `GET`'s or an upload's query, the router let through as the route's input, refusing a malformed one with 400 and the
   * schema's reason, and answers it. An upload's `bytes` are its body, which the router read up to the route's limit. An artifact route's
   * input is `{name}`, the name its address gives after the page key.
   */
  answer(body: unknown, context: RouteContext, bytes?: Buffer): A;
}

/**
 * Joins a declaration to the server's handler, which runs only on input the declaration parsed. `malformed` is told of a body the declaration
 * refuses, as a session's report refused is recorded for that session.
 */
export function handleRoute<I, O>(route: Route<I, O> | ControlRoute<I, O>, handle: (input: I, context: RouteContext) => Promise<RouteReply<O>>, malformed?: (body: unknown, error: string) => void): RouteHandler;
export function handleRoute<I, O>(route: PublicReadRoute<I, O>, handle: (input: I, context: RouteContext) => RouteReply<O>): RouteHandler<Reply>;
export function handleRoute<I>(route: DownloadRoute<I>, handle: (input: I, context: RouteContext) => DownloadReply): RouteHandler<Reply>;
export function handleRoute<I, O>(route: Route<I, O> | ControlRoute<I, O> | PublicReadRoute<I, O> | DownloadRoute<I>, handle: (input: I, context: RouteContext) => Reply | Promise<Reply>, malformed?: (body: unknown, error: string) => void): RouteHandler<Reply | Promise<Reply>> {
  const answer = (body: unknown, context: RouteContext): Reply | Promise<Reply> => {
    const input = route.input.parse(body);

    if ('error' in input) {
      malformed?.(body, input.error);
      return { status: 400, body: { error: input.error, code: REFUSAL.invalidInput } };
    }

    return handle(input.value, context);
  };

  return { route, answer: route.response === 'download' || route.access.cookie === 'optional' ? answer : async (body, context) => answer(body, context) };
}

/** What the router learned of a stream's caller: where it came from, its sign-in, and its page key, empty for a stream that names none. */
export interface StreamCaller {
  request: IncomingMessage;
  response: ServerResponse;
  origin: PageOrigin;
  signIn: string | null;
  key: string;
}

/** A declared stream with the server's opener, for a caller the router let through. */
export interface StreamHandler {
  route: StreamRoute<unknown>;
  /** Parses the query as the stream's input and opens the stream; why the query is refused, or null once it opened. */
  open(caller: StreamCaller, query: unknown): string | null;
}

/** Joins a stream's declaration to the server's opener, which runs only on a query the declaration parsed. */
export function handleStream<I>(route: StreamRoute<I>, open: (caller: StreamCaller, input: I) => void): StreamHandler {
  return {
    route,
    open: (caller, query) => {
      const input = route.input.parse(query);

      if ('error' in input) {
        return input.error;
      }

      open(caller, input.value);
      return null;
    },
  };
}

/** Joins an upload route's declaration to the server's handler, which runs only on a query the declaration parsed, with the file's bytes. */
export function handleUpload<I, O>(route: UploadRoute<I, O>, handle: (input: I, bytes: Buffer, context: RouteContext) => Promise<RouteReply<O>>): RouteHandler {
  return {
    route,
    answer: async (query, context, bytes = Buffer.alloc(0)) => {
      const input = route.input.parse(query);

      return 'error' in input ? { status: 400, body: { error: input.error, code: REFUSAL.invalidInput } } : handle(input.value, bytes, context);
    },
  };
}

/** Joins a file route's declaration to the server's handler, which answers a file or a refusal. */
export function handleFileRoute<I>(route: FileRoute<I>, handle: (input: I, context: RouteContext) => Promise<FileReply>): RouteHandler {
  return {
    route,
    answer: async (query, context) => {
      const input = route.input.parse(query);

      return 'error' in input ? { status: 400, body: { error: input.error, code: REFUSAL.invalidInput } } : handle(input.value, context);
    },
  };
}

/** Joins an artifact route's declaration to the server's lookup of a name for a page key, null for any name it does not serve. */
export function handleArtifact(route: ArtifactRoute, find: (name: string, context: RouteContext) => ArtifactFile | null): RouteHandler {
  return {
    route,
    answer: async (body, context) => {
      const input = route.input.parse(body);
      const file = 'error' in input ? null : find(input.value.name, context);

      return file === null ? NO_ARTIFACT : { status: 200, body: null, artifact: file };
    },
  };
}
