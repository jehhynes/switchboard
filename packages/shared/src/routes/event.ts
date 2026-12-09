// An event of the page's stream declared once, which the server emits and the web page decodes (architecture.md § Web page).
import type { Result, Schema } from './schema.js';

/** An SSE event: its name and the payload both ends parse by. */
export interface StreamEvent<N extends string, T> {
  name: N;
  payload: Schema<T>;
}

/** The event a stream's frame carries: its name with its payload's fields. */
export type Decoded<E> = E extends StreamEvent<infer N, infer T> ? { type: N } & T : never;

/**
 * Decodes a frame's data by the declaration of its event name: the event, a failure naming what did not parse, or null for a name not
 * declared, which a reader ignores, as an older page ignores a newer server's events.
 */
export function decodeEvent<E extends StreamEvent<string, unknown>>(events: readonly E[], name: string, data: string): Result<Decoded<E>> | null {
  const event = events.find((one) => one.name === name);

  if (event === undefined) {
    return null;
  }

  let json: unknown;

  try {
    json = JSON.parse(data);
  } catch {
    return { error: `${name}: Expected JSON.` };
  }

  const parsed = event.payload.parse(json);

  return 'error' in parsed ? { error: `${name}: ${parsed.error}` } : { value: { ...(parsed.value as object), type: name } as Decoded<E> };
}
