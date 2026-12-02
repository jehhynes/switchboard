import type { Disposable, Pty } from '../host.js';

/** A pseudo-terminal a test writes output to and exits, over time, as a program would; a fake, since the host listens to it across calls. */
export class FakePty implements Pty {
  readonly writes: string[] = [];
  readonly sizes: Array<[number, number]> = [];
  /** Runs inside resize, as a program that redraws at once would. */
  onResize: ((pty: FakePty) => void) | null = null;
  #data: Array<(data: string) => void> = [];
  #exit: Array<(exit: { exitCode: number }) => void> = [];

  constructor(readonly pid: number, readonly file: string, readonly args: string[], readonly options: { cwd: string; env: Record<string, string>; cols: number; rows: number }) {}

  onData(listener: (data: string) => void): Disposable {
    this.#data.push(listener);

    return { dispose: () => (this.#data = this.#data.filter((one) => one !== listener)) };
  }

  onExit(listener: (exit: { exitCode: number }) => void): Disposable {
    this.#exit.push(listener);

    return { dispose: () => (this.#exit = this.#exit.filter((one) => one !== listener)) };
  }

  /** The listeners still registered. */
  listeners(): number {
    return this.#data.length + this.#exit.length;
  }

  write(data: string): void {
    this.writes.push(data);
  }

  resize(cols: number, rows: number): void {
    this.sizes.push([cols, rows]);
    this.onResize?.(this);
  }

  emit(data: string): void {
    for (const listener of this.#data) {
      listener(data);
    }
  }

  exit(exitCode: number): void {
    for (const listener of this.#exit) {
      listener({ exitCode });
    }
  }
}
