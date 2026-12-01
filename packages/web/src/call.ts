// The page's typed client: it calls a declared route (packages/core/src/route.ts) and parses the answer by the declaration.
import { PAGE_COMMAND_PATH } from '@switchboard/core/route';
import type { Route } from '@switchboard/core/route';
import { FAILURE_TEXT } from './request.js';

export interface Posted {
  status: number;
  body: Record<string, unknown>;
}

/** Posts a page command by its name with the page key, giving up after `timeout`. */
export type Post = (name: string, body: Record<string, unknown>, options: { timeout: number }) => Promise<Posted>;

/** A route's parsed answer, or the answer that failed: a refusal, no answer, or one the declaration does not read, its body saying why. */
export type Called<O> = { value: O } | { failed: Posted };

export async function call<I extends Record<string, unknown>, O>(post: Post, route: Route<I, O>, input: I): Promise<Called<O>> {
  const answer = await post(route.path.slice(PAGE_COMMAND_PATH.length), input, { timeout: route.timeoutMs });

  if (answer.status !== 200) {
    return { failed: answer };
  }

  const parsed = route.response.parse(answer.body);

  if ('error' in parsed) {
    console.warn(`Switchboard: ${route.path} answered in another form: ${parsed.error}`);
    return { failed: { status: answer.status, body: { error: FAILURE_TEXT.bad } } };
  }

  return { value: parsed.value };
}
