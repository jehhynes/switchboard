/**
 * Whether the server runs (architecture.md § Server lifecycle): started once its startup has recovered what an earlier server left, and stopped
 * once it begins to stop, after which an operation that ends acts on nothing it read.
 */
export class RunState {
  #started = false;
  #stopped = false;

  start(): void {
    this.#started = true;
  }

  stop(): void {
    this.#stopped = true;
  }

  stopped(): boolean {
    return this.#stopped;
  }

  /** Started and not stopped: the time providers' timers and watches act. */
  running(): boolean {
    return this.#started && !this.#stopped;
  }
}
