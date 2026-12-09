// The page's typed client: it calls a declared route (packages/shared/src/routes/route.ts), a command, a read or an upload, and parses the answer
// by the declaration.
import { PAGE_COMMAND_PATH } from '@switchboard/shared/routes/route';
import type { FileRoute, Route, UploadRoute } from '@switchboard/shared/routes/route';
import { FAILURE_TEXT, timedFetch } from './request.js';
import type { RequestDeps } from './request.js';

export interface Posted {
  status: number;
  body: Record<string, unknown>;
}

/** Posts a page command by its name with the page key, giving up after `timeout`. */
export type Post<P extends Posted = Posted> = (name: string, body: Record<string, unknown>, options: { timeout: number }) => Promise<P>;

/**
 * A route's parsed answer, or the answer that failed, as `post` gave it: a refusal, no answer, or one the declaration does not read, its body
 * saying why.
 */
export type Called<O, P extends Posted = Posted> = { value: O } | { failed: P };

export async function call<I extends Record<string, unknown>, O, P extends Posted = Posted>(post: Post<P>, route: Route<I, O>, input: I): Promise<Called<O, P>> {
  const answer = await post(route.path.slice(PAGE_COMMAND_PATH.length), input, { timeout: route.timeoutMs });

  if (answer.status !== 200) {
    return { failed: answer };
  }

  const parsed = route.response.parse(answer.body);

  if ('error' in parsed) {
    console.warn(`Switchboard: ${route.path} answered in another form: ${parsed.error}`);
    return { failed: { ...answer, body: { error: FAILURE_TEXT.bad } } };
  }

  return { value: parsed.value };
}

/** A read's answer: its parsed value and `ETag`, unchanged since the `ETag` the page sent (304), or why it failed, its body saying why. */
export type ReadAnswer<O> = { value: O; etag: string | null } | { unchanged: true } | { failed: { status: number; body: Record<string, unknown> } };

/** A `GET` or upload route's address for a page key and its input, each field given a query parameter in the input's order. */
export function routeUrl<I extends Record<string, string | undefined>>(route: Route<I, unknown, 'GET'> | FileRoute<I> | UploadRoute<I, unknown>, key: string, input: I): string {
  const query = Object.entries({ pageKey: key, ...input }).filter((entry): entry is [string, string] => entry[1] !== undefined);

  return `${route.path}?${query.map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join('&')}`;
}

/**
 * Reads a `GET` route for a page key, giving up after the declaration's deadline, and parses the answer by the declaration. `etag`, the one an
 * earlier answer carried, makes an unchanged answer 304; `cache` is the browser cache's use, as `no-store` for a local file's contents. A
 * failure's body has an `error` sentence, the server's own when it gave one.
 */
export async function read<I extends Record<string, string | undefined>, O>(deps: RequestDeps, route: Route<I, O, 'GET'>, key: string, input: I, etag: string | null = null, cache?: RequestCache): Promise<ReadAnswer<O>> {
  let response: Response;
  let body: Record<string, unknown>;

  try {
    response = await timedFetch(deps, route.timeoutMs)(routeUrl(route, key, input), { credentials: 'same-origin', ...(cache === undefined ? {} : { cache }), ...(etag === null ? {} : { headers: { 'If-None-Match': etag } }) });

    if (response.status === 304 && etag !== null) {
      return { unchanged: true };
    }

    body = ((await response.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;
  } catch (failure) {
    return { failed: { status: 0, body: { error: `The server did not answer: ${String(failure)}` } } };
  }

  if (!response.ok) {
    return { failed: { status: response.status, body: { ...body, error: String(body['error'] ?? `Switchboard could not load this (status ${response.status}). Try again.`) } } };
  }

  const parsed = route.response.parse(body);

  if ('error' in parsed) {
    console.warn(`Switchboard: ${route.path} answered in another form: ${parsed.error}`);
    return { failed: { status: 200, body: { error: FAILURE_TEXT.bad } } };
  }

  return { value: parsed.value, etag: response.headers?.get?.('ETag') ?? null };
}

/** An upload's answer: its parsed value, or the server's refusal or an answer the declaration does not read, its body saying why. */
export type Uploaded<O> = { value: O } | { failed: { status: number; body: Record<string, unknown> } };

/**
 * Posts a file's bytes to an upload route for a page key, giving up after the declaration's deadline, and parses the answer by the declaration.
 * It rejects, as `fetch` does, when no answer comes or `signal` aborts it.
 */
export async function upload<I extends Record<string, string | undefined>, O>(deps: RequestDeps, route: UploadRoute<I, O>, key: string, input: I, file: Blob, signal: AbortSignal): Promise<Uploaded<O>> {
  const response = await timedFetch(deps, route.timeoutMs)(routeUrl(route, key, input), {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'Content-Type': file.type === '' ? 'application/octet-stream' : file.type },
    body: file,
    signal,
  });
  const body = ((await response.json().catch(() => ({}))) ?? {}) as Record<string, unknown>;

  if (!response.ok) {
    return { failed: { status: response.status, body } };
  }

  const parsed = route.response.parse(body);

  if ('error' in parsed) {
    console.warn(`Switchboard: ${route.path} answered in another form: ${parsed.error}`);
    return { failed: { status: response.status, body: { error: FAILURE_TEXT.bad } } };
  }

  return { value: parsed.value };
}
