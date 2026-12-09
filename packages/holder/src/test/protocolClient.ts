import { connect } from 'node:net';
import type { Socket } from 'node:net';
import { LineReader } from '../protocol.js';
import { TOKEN } from './hostFixtures.js';

/** A raw protocol connection that records every message it receives. */
export class Raw {
  readonly messages: Array<Record<string, unknown>> = [];
  closed = false;
  readonly #reader = new LineReader(64 * 1024 * 1024);
  readonly #waiters: Array<() => void> = [];

  private constructor(readonly socket: Socket) {
    socket.on('data', (chunk: Buffer) => {
      const lines = this.#reader.push(chunk);

      for (const line of Array.isArray(lines) ? lines : []) {
        this.messages.push(JSON.parse(line) as Record<string, unknown>);
      }

      this.#wake();
    });
    socket.on('close', () => {
      this.closed = true;
      this.#wake();
    });
    socket.on('error', () => undefined);
  }

  static open(port: number, allowHalfOpen = false): Promise<Raw> {
    return new Promise((resolve, reject) => {
      const socket = connect({ port, host: '127.0.0.1', allowHalfOpen }, () => resolve(new Raw(socket)));

      socket.once('error', reject);
    });
  }

  static async ready(port: number): Promise<Raw> {
    const raw = await Raw.open(port);

    raw.send({ type: 'hello', token: TOKEN });
    await raw.until((m) => m.type === 'welcome');

    return raw;
  }

  send(message: Record<string, unknown>): void {
    this.socket.write(JSON.stringify(message) + '\n');
  }

  #wake(): void {
    for (const waiter of this.#waiters.splice(0)) {
      waiter();
    }
  }

  /** Waits for a message that matches, failing after 3 seconds. */
  async until(match: (message: Record<string, unknown>) => boolean): Promise<Record<string, unknown>> {
    const deadline = Date.now() + 3000;

    for (;;) {
      const found = this.messages.find(match);

      if (found !== undefined) {
        return found;
      }

      if (this.closed || Date.now() > deadline) {
        throw new Error(`No matching message; got ${JSON.stringify(this.messages).slice(0, 500)}`);
      }

      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, 50);

        this.#waiters.push(() => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  }

  async untilClosed(): Promise<void> {
    const deadline = Date.now() + 3000;

    while (!this.closed) {
      if (Date.now() > deadline) {
        throw new Error('The connection stayed open.');
      }

      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }
}
