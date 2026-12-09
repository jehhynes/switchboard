import type { StreamEvent } from '@switchboard/shared/routes/event';
import { HELLO } from '@switchboard/shared/routes/pageEvents';
import type { Hello } from '@switchboard/shared/routes/pageEvents';

/** The page stream's version (architecture.md § Conversation API), in each frame and `hello`. */
export const PAGE_PROTOCOL = 1;

/** Sends an event on one stream, through its declaration. */
export type Send = <N extends string, T>(event: StreamEvent<N, T>, payload: NoInfer<T>) => void;

/**
 * A feature's share of the page's stream: its fields of `hello`, which only read, and what it does once a stream opened and once a key's last
 * stream closed.
 */
export interface HelloPart {
  /** Reads what the key's page shows that the server has not read yet, which can change other parts' fields, before any part's `hello`. */
  read?(key: string): void;
  hello(key: string): Partial<Hello>;
  /** A stream of `key` opened and got its `hello`; `send` writes to that stream alone. */
  opened?(key: string, send: Send): void;
  /** The last stream of `key` closed. */
  closed?(key: string): void;
}

export interface PageEventsDeps {
  /** Whether a connected page holds the key. */
  isPage(key: string): boolean;
  now(): number;
}

/**
 * The page's events (architecture.md § Web page): the open streams by page key, each event sent to a key's streams, what each key was last sent
 * so a feature sends only a change, and the `hello` the parts features register assemble. It knows no feature.
 */
export class PageEvents {
  readonly #streams = new Map<string, Set<Send>>();
  /** What each key was last sent, by a feature's slot name, as JSON. */
  readonly #shown = new Map<string, Map<string, string>>();
  readonly #parts: HelloPart[] = [];
  #seq = 0;

  constructor(private readonly deps: PageEventsDeps) {}

  /** Adds a feature's part; `hello` carries the parts' fields in the order they were registered. */
  register(part: HelloPart): void {
    this.#parts.push(part);
  }

  /** Opens a stream of `key` with its `hello`; null for a key no connected page holds. */
  open(key: string, write: (frame: string) => void): { close(): void } | null {
    if (!this.deps.isPage(key)) {
      return null;
    }

    const send: Send = (event, payload) => write(this.#frame(event, payload));
    const hello = this.hello(key);
    const streams = this.#streams.get(key) ?? new Set<Send>();

    streams.add(send);
    this.#streams.set(key, streams);
    send(HELLO, hello);

    for (const part of this.#parts) {
      part.opened?.(key, send);
    }

    return {
      close: () => {
        streams.delete(send);

        if (streams.size === 0) {
          this.#streams.delete(key);
          this.#shown.delete(key);

          for (const part of this.#parts) {
            part.closed?.(key);
          }
        }
      },
    };
  }

  /** The key's whole state: the protocol, a page's key, then each part's fields, once every part has read what the page shows. */
  hello(key: string): Hello {
    for (const part of this.#parts) {
      part.read?.(key);
    }

    const hello: Hello = { protocol: PAGE_PROTOCOL, ...(this.deps.isPage(key) ? { key } : {}) };

    for (const part of this.#parts) {
      Object.assign(hello, part.hello(key));
    }

    return hello;
  }

  /** Sends an event to every stream of `key`; nothing for a key with none. */
  notify<N extends string, T>(key: string, event: StreamEvent<N, T>, payload: NoInfer<T>): void {
    for (const send of this.#streams.get(key) ?? []) {
      send(event, payload);
    }
  }

  /** The keys with an open stream. */
  keys(): string[] {
    return [...this.#streams.keys()];
  }

  /** The keys of connected pages with an open stream. */
  pages(): string[] {
    return this.keys().filter((key) => this.deps.isPage(key));
  }

  /** Whether `key` has an open stream. */
  isOpen(key: string): boolean {
    return this.#streams.has(key);
  }

  /** Records `value` as what `key` was last sent in `slot`, as a `hello` sends it. */
  remember(key: string, slot: string, value: unknown): void {
    const shown = this.#shown.get(key) ?? new Map<string, string>();

    shown.set(slot, JSON.stringify(value));
    this.#shown.set(key, shown);
  }

  /** Whether `value` is what `key` was last sent in `slot`. */
  shows(key: string, slot: string, value: unknown): boolean {
    return this.#shown.get(key)?.get(slot) === JSON.stringify(value);
  }

  /** For a key with an open stream, whether `value` differs from what it was last sent in `slot`, recording it as sent when it does. */
  changed(key: string, slot: string, value: unknown): boolean {
    return this.changedKeys([key], slot, value).length > 0;
  }

  /** Of `keys`, those with an open stream whose last value sent in `slot` differs from `value`, each recorded as sent it; `value` is read once. */
  changedKeys(keys: readonly string[], slot: string, value: unknown): string[] {
    const text = JSON.stringify(value);

    return keys.filter((key) => {
      const shown = this.#shown.get(key) ?? new Map<string, string>();

      if (!this.isOpen(key) || shown.get(slot) === text) {
        return false;
      }

      shown.set(slot, text);
      this.#shown.set(key, shown);
      return true;
    });
  }

  /** Forgets what `key` was last sent in `slot`. */
  forget(key: string, slot: string): void {
    this.#shown.get(key)?.delete(slot);
  }

  /** The SSE frame of an event, with its sequence number and time. */
  #frame<N extends string, T>(event: StreamEvent<N, T>, payload: NoInfer<T>): string {
    const seq = ++this.#seq;

    return `id: ${seq}\nevent: ${event.name}\ndata: ${JSON.stringify({ v: PAGE_PROTOCOL, seq, type: event.name, at: this.deps.now(), ...payload })}\n\n`;
  }
}
