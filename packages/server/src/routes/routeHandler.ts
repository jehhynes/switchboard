import type { IncomingMessage, ServerResponse } from 'node:http';
import { REFUSAL } from '@volant/shared/routes/route';
import type { Route, ArtifactRoute, ControlRoute, DownloadRoute, FileRoute, PublicReadRoute, RefusalCode, StreamRoute, UploadRoute } from '@volant/shared/routes/route';
import type { PageOrigin } from '../access/pageAccess.js';
import { checkScope } from '../access/pageScopes.js';
import type { PageScope, ScopeIds, ScopeRefusal, ScopeSource, SessionScope, WorkItemScope } from '../access/pageScopes.js';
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
  /** The pages' scopes, which the router checks a `work-item` or `session` route against; the page port's alone. */
  scopes?: ScopeSource;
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

/** A file route handler's answer: the file under its media type, with an `ETag` when a request that sends it back may get 304, or a refusal. */
export type FileReply = { status: 200; body: null; file: ServedFile; etag?: string } | Refusal;

export type DownloadReply = { status: 200; body: null; download: Buffer } | Refusal;

/** A route handler's answer to `R`. */
export type ReplyTo<R> = R extends Route<infer _, infer O> ? RouteReply<O> : R extends UploadRoute<infer _, infer O> ? RouteReply<O> : R extends ControlRoute<infer _, infer O> ? RouteReply<O> : never;
/** A declared route with the server's handler for its parsed input. */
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
  declares(route, 'none', 'page');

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

/** Throws at startup for a handler that does not take the scope its route declares, so no scoped route is served unchecked. */
function declares(route: { path: string; access: { scope: string } }, ...scopes: string[]): void {
  if (!scopes.includes(route.access.scope)) {
    throw new Error(`${route.path} declares the ${route.access.scope} scope, which this handler does not take.`);
  }
}

/** The router's check of a scoped route's input against the page's scope: the checked scope, or why not. */
function scopeOf(route: { path: string; access: { scope: string } }, need: 'work-item' | 'session', input: unknown, context: RouteContext, earlier = false): ScopeRefusal | WorkItemScope {
  if (context.scopes === undefined) {
    throw new Error(`${route.path} needs the page's scopes, which only the page's router has.`);
  }

  return checkScope(context.scopes, context.key, need, input as ScopeIds, earlier);
}

/**
 * A route's answer before the scope is checked, or undefined to go on: a refusal of its input that comes first, or a repeated command's first
 * answer, so a command retried after its scope moved answers as it first did. `shown` is the page's scope as it is now, unchecked, for a command
 * whose repeat is kept by the work item the page shows.
 */
export type Before<I, O> = (input: I, context: RouteContext, shown: PageScope | null) => RouteReply<O> | Promise<RouteReply<O>> | undefined;

/**
 * A scoped route's options: its answer before the scope check ({@link Before}), and its answer when the scope does not hold, such as the same
 * refusal kept as a command's first answer.
 */
export interface ScopedOptions<I, O> {
  before?: Before<I, O>;
  refused?: (why: ScopeRefusal, context: RouteContext, input: I) => RouteReply<O>;
  /** A `session` route that also acts on an earlier session the page shows that takes a reply: a reply in it, or what goes with one. */
  earlier?: true;
}

/** Joins a `work-item` or `session` route to the handler, which runs on parsed input once the router checked its scope, and gets that scope. */
function handleScoped<I, O, S extends WorkItemScope>(route: Route<I, O>, need: 'work-item' | 'session', handle: (input: I, scope: S, context: RouteContext) => Promise<RouteReply<O>>, { before, refused, earlier }: ScopedOptions<I, O>): RouteHandler {
  declares(route, need);

  return {
    route,
    answer: async (body, context) => {
      const input = route.input.parse(body);

      if ('error' in input) {
        return { status: 400, body: { error: input.error, code: REFUSAL.invalidInput } };
      }

      // Found in the same turn as the handler runs, so a repeat that comes while the first runs finds it.
      const first = before?.(input.value, context, context.scopes?.isPage(context.key) === true ? context.scopes.scope(context.key) : null);

      if (first !== undefined) {
        return first;
      }

      const scope = scopeOf(route, need, input.value, context, earlier === true);

      return 'recheck' in scope ? handle(input.value, scope as S, context) : (refused?.(scope, context, input.value) ?? scope);
    },
  };
}

/** Joins a `work-item` route to the handler, which gets the page's selected work item as the router checked it. */
export function handleWorkItemRoute<I, O>(route: Route<I, O>, handle: (input: I, scope: WorkItemScope, context: RouteContext) => Promise<RouteReply<O>>, options: ScopedOptions<I, O> = {}): RouteHandler {
  return handleScoped(route, 'work-item', handle, options);
}

/** Joins a `session` route to the handler, which gets the page's current session as the router checked it. */
export function handleSessionRoute<I, O>(route: Route<I, O>, handle: (input: I, scope: SessionScope, context: RouteContext) => Promise<RouteReply<O>>, options: ScopedOptions<I, O> = {}): RouteHandler {
  return handleScoped(route, 'session', handle, options);
}

/** What the router learned of a stream's caller: where it came from, its sign-in, and its page key, empty for a stream that names none. */
export interface StreamCaller {
  request: IncomingMessage;
  response: ServerResponse;
  origin: PageOrigin;
  signIn: string | null;
  key: string;
  /** The pages' scopes, which the router checks a `work-item` stream against. */
  scopes?: ScopeSource;
}

/** A declared stream with the server's opener, for a caller the router let through. */
export interface StreamHandler {
  route: StreamRoute<unknown>;
  /** Parses the query as the stream's input and opens the stream; why the query is refused, or null once it opened. */
  open(caller: StreamCaller, query: unknown): string | null;
}

/** Joins a stream's declaration to the server's opener, which runs only on a query the declaration parsed. */
export function handleStream<I>(route: StreamRoute<I>, open: (caller: StreamCaller, input: I) => void): StreamHandler {
  declares(route, 'none', 'page');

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

/**
 * Joins a `work-item` stream's declaration to the server's opener, which runs on a parsed query once the router checked its scope; `refused`
 * tells the caller why the scope does not hold, on a stream the opener's own events carry.
 */
export function handleWorkItemStream<I>(route: StreamRoute<I>, open: (caller: StreamCaller, input: I, scope: WorkItemScope) => void, refused: (caller: StreamCaller, why: ScopeRefusal) => void): StreamHandler {
  declares(route, 'work-item');

  return {
    route,
    open: (caller, query) => {
      const input = route.input.parse(query);

      if ('error' in input) {
        return input.error;
      }

      const scope = scopeOf(route, 'work-item', input.value, { key: caller.key, remote: caller.origin.host !== null, ...(caller.scopes === undefined ? {} : { scopes: caller.scopes }) });

      if ('recheck' in scope) {
        open(caller, input.value, scope);
      } else {
        refused(caller, scope);
      }

      return null;
    },
  };
}

/**
 * Joins a `session` upload route's declaration to the server's handler, which runs only on a query the declaration parsed, once the file's bytes
 * are read and the router checked the scope; `earlier` also takes an earlier session the page shows that takes a reply.
 */
export function handleUpload<I, O>(route: UploadRoute<I, O>, handle: (input: I, bytes: Buffer, scope: SessionScope, context: RouteContext) => Promise<RouteReply<O>>, earlier = false): RouteHandler {
  declares(route, 'session');

  return {
    route,
    answer: async (query, context, bytes = Buffer.alloc(0)) => {
      const input = route.input.parse(query);

      if ('error' in input) {
        return { status: 400, body: { error: input.error, code: REFUSAL.invalidInput } };
      }

      const scope = scopeOf(route, 'session', input.value, context, earlier);

      return 'recheck' in scope ? handle(input.value, bytes, scope as SessionScope, context) : scope;
    },
  };
}

/** Joins a `page` upload route's declaration to the server's handler, which runs only on a query the declaration parsed, once the file's bytes are read. */
export function handlePageUpload<I, O>(route: UploadRoute<I, O>, handle: (input: I, bytes: Buffer, context: RouteContext) => Promise<RouteReply<O>>): RouteHandler {
  declares(route, 'page');

  return {
    route,
    answer: async (query, context, bytes = Buffer.alloc(0)) => {
      const input = route.input.parse(query);

      return 'error' in input ? { status: 400, body: { error: input.error, code: REFUSAL.invalidInput } } : handle(input.value, bytes, context);
    },
  };
}

/** Joins a file route that names no page key, which the page's sign-in alone allows, to the server's handler. */
export function handlePageFile<I>(route: FileRoute<I>, handle: (input: I, context: RouteContext) => Promise<FileReply>): RouteHandler {
  declares(route, 'none');

  return {
    route,
    answer: async (query, context) => {
      const input = route.input.parse(query);

      return 'error' in input ? { status: 400, body: { error: input.error, code: REFUSAL.invalidInput } } : handle(input.value, context);
    },
  };
}

/**
 * Joins a `work-item` file route's declaration to the server's handler, which answers a file or a refusal for the scope the router checked;
 * `refused` is the route's own answer when the scope does not hold.
 */
export function handleFileRoute<I>(route: FileRoute<I>, handle: (input: I, scope: WorkItemScope, context: RouteContext) => Promise<FileReply>, refused?: (why: ScopeRefusal, context: RouteContext) => FileReply): RouteHandler {
  declares(route, 'work-item');

  return {
    route,
    answer: async (query, context) => {
      const input = route.input.parse(query);

      if ('error' in input) {
        return { status: 400, body: { error: input.error, code: REFUSAL.invalidInput } };
      }

      const scope = scopeOf(route, 'work-item', input.value, context);

      return 'recheck' in scope ? handle(input.value, scope, context) : (refused?.(scope, context) ?? scope);
    },
  };
}

/**
 * Joins an artifact route's declaration to the server's lookup of a name in the page's work item, which the router checked; null for any name
 * it does not serve. A page key outside its scope is answered as a name it does not serve.
 */
export function handleArtifact(route: ArtifactRoute, find: (name: string, scope: WorkItemScope) => ArtifactFile | null): RouteHandler {
  declares(route, 'work-item');

  return {
    route,
    answer: async (body, context) => {
      const input = route.input.parse(body);
      const scope = 'error' in input ? null : scopeOf(route, 'work-item', input.value, context);
      const file = 'error' in input || scope === null || !('recheck' in scope) ? null : find(input.value.name, scope);

      return file === null ? NO_ARTIFACT : { status: 200, body: null, artifact: file };
    },
  };
}
