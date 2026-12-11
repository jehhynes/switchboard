import type { LogLevel } from '@volant/domain/contract/log';
import { Worker } from 'node:worker_threads';
import type { ReadModel } from './readModel.js';
import type { Snapshot, SnapshotInputs } from './snapshot.js';
import type { SnapshotReply, SnapshotRequest, SnapshotWorkerData } from './snapshotWorker.js';

/** A build: the snapshot, the read model built from it, and how long the main thread waited for it. */
export interface Built {
  snapshot: Snapshot;
  model: ReadModel;
  ms: number;
}

export interface SnapshotBuilderOptions {
  /** The runtime's inputs, read when each build starts, so a build reflects every change before it. */
  inputs(): SnapshotInputs;
  /** Builds on the main thread, when there is no worker script or the worker failed. */
  inThread(inputs: SnapshotInputs): { snapshot: Snapshot; model: ReadModel };
  /** Called with each finished build, which a window then gets whole. */
  onBuilt(built: Built): void;
  /** The worker's script and data; null builds on the main thread. */
  worker: { script: string; data: SnapshotWorkerData } | null;
  now(): number;
  log(line: string, level?: LogLevel): void;
  /** Hears each provider defect a worker build found, as `inThread` reports its own. */
  defect?(reason: string): void;
}

/**
 * Builds the snapshot in a worker thread, one build at a time, so the main thread stays free for conversation events and the store's reads never
 * block it. A change during a build asks for one more build after it. A worker that fails is replaced by
 * builds on the main thread, logged once. A build on demand can finish while a worker build that began before it still runs: each build takes a
 * generation and publishes only if no later generation has, so an older build never replaces a newer one.
 */
export class SnapshotBuilder {
  #worker: Worker | null = null;
  #building = false;
  /** A change came that no published build reflects yet. */
  #dirty = false;
  /** A change came since the latest build began, published or built on demand. */
  #stale = false;
  #nextId = 1;
  /** Advances on every change and every build on demand. */
  #generation = 0;
  /** The generation of the latest published build. */
  #published = 0;
  #latest: Built | null = null;
  /** The latest build given to the windows. */
  #delivered: Built | null = null;
  #closed = false;
  #failed = false;
  /** Builds the worker has not answered, by request ID; a worker that fails settles them on the main thread. */
  readonly #pending = new Map<number, { inputs: SnapshotInputs; resolve: (built: Omit<Built, 'ms'>) => void; reject: (error: Error) => void }>();

  constructor(private readonly options: SnapshotBuilderOptions) {
    if (options.worker !== null) {
      this.#start(options.worker);
    }
  }

  /** Whether builds run on the main thread. */
  get inThread(): boolean {
    return this.#worker === null;
  }

  /** The latest build, or null before the first. */
  latest(): Built | null {
    return this.#latest;
  }

  /** Whether a change came since the latest build began. */
  get dirty(): boolean {
    return this.#stale || this.#latest === null;
  }

  /** Builds now on the main thread and publishes it, for callers that need a current view before the next build lands. */
  buildNow(): Built {
    const started = this.options.now();
    const generation = ++this.#generation;
    const built = { ...this.options.inThread(this.options.inputs()), ms: 0 };

    built.ms = this.options.now() - started;
    this.#stale = false;
    this.#latest = built;
    this.#published = generation;

    return built;
  }

  /** The latest build for a reader; on the main thread, built again when a change came since, so the reader sees it at once. */
  views(): Built {
    return this.inThread && this.dirty ? this.buildNow() : (this.#latest ?? this.buildNow());
  }

  /**
   * The latest build when it reflects every change, else a build now on the main thread, for a check that must see the state as it is now: a
   * worker build lands only after it runs, so a state shorter than a build, such as a resume, would never reach the check otherwise.
   */
  current(): Built {
    return this.#latest !== null && this.#published === this.#generation ? this.#latest : this.buildNow();
  }

  /**
   * Builds now on the main thread and gives it to the windows, for a change they must see before a worker build could land; a build or its
   * delivery that fails is logged and left to a scheduled build, as a worker build's failure is.
   */
  publishNow(): void {
    if (this.#closed) {
      return;
    }

    let built: Built;

    try {
      built = this.buildNow();
    } catch (error) {
      this.options.log(`snapshot build failed: ${String(error)}`, 'warn');
      this.schedule();
      return;
    }

    try {
      this.#deliver(built);
    } catch (error) {
      this.options.log(`snapshot delivery failed: ${String(error)}`, 'warn');
      this.schedule();
    }
  }

  /** Asks for a build; builds that are asked for during one run once after it. */
  schedule(): void {
    if (this.#closed) {
      return;
    }

    this.#generation++;
    this.#dirty = true;
    this.#stale = true;

    if (!this.#building) {
      this.#building = true;
      setImmediate(() => void this.#run());
    }
  }

  /** Stops building; resolves once the worker has ended and so closed its read-only store. */
  async close(): Promise<void> {
    const worker = this.#worker;

    this.#closed = true;
    this.#worker = null;
    await worker?.terminate();
  }

  async #run(): Promise<void> {
    while (this.#dirty && !this.#closed) {
      this.#dirty = false;
      this.#stale = false;

      const started = this.options.now();
      const generation = this.#generation;
      let built: Omit<Built, 'ms'>;

      try {
        built = await this.#build(this.options.inputs());
      } catch (error) {
        this.options.log(`snapshot build failed: ${String(error)}`, 'warn');

        // A build on demand published meanwhile still reaches the windows, which get no build on demand otherwise.
        if (generation < this.#published && !this.#closed) {
          this.#deliver(this.#latest!);
        }

        continue;
      }

      if (this.#closed) {
        break;
      }

      // A build on demand published meanwhile is newer than this one; the windows get it instead, as they get no build on demand otherwise.
      if (generation >= this.#published) {
        this.#latest = { ...built, ms: this.options.now() - started };
        this.#published = generation;
      }

      this.#deliver(this.#latest!);
    }

    this.#building = false;
  }

  /** Gives the windows `built`, once it has reached them. */
  #deliver(built: Built): void {
    if (built !== this.#delivered) {
      this.options.onBuilt(built);
      this.#delivered = built;
    }
  }

  #build(inputs: SnapshotInputs): Promise<Omit<Built, 'ms'>> {
    const worker = this.#worker;

    if (worker === null) {
      return Promise.resolve(this.options.inThread(inputs));
    }

    const id = this.#nextId++;

    return new Promise((resolve, reject) => {
      this.#pending.set(id, { inputs, resolve, reject });
      worker.postMessage({ id, inputs } satisfies SnapshotRequest);
    });
  }

  #reply(reply: SnapshotReply): void {
    const pending = this.#pending.get(reply.id);

    if (pending === undefined) {
      return;
    }

    this.#pending.delete(reply.id);

    if ('error' in reply) {
      pending.reject(new Error(reply.error));
    } else {
      for (const reason of reply.defects ?? []) {
        this.options.defect?.(reason);
      }

      pending.resolve({ snapshot: JSON.parse(reply.snapshot) as Snapshot, model: JSON.parse(reply.model) as ReadModel });
    }
  }

  #start(worker: { script: string; data: SnapshotWorkerData }): void {
    try {
      this.#worker = new Worker(worker.script, { workerData: worker.data });
      this.#worker.unref();
      this.#worker.on('message', (reply: SnapshotReply) => this.#reply(reply));
      this.#worker.on('error', (error) => this.#fail(error as Error));
      this.#worker.on('exit', (code) => {
        if (!this.#closed) {
          this.#fail(new Error(`it exited with code ${code}`));
        }
      });
    } catch (error) {
      this.#fail(error as Error);
    }
  }

  #fail(error: Error): void {
    if (!this.#failed) {
      this.#failed = true;
      this.options.log(`snapshot worker failed, building on the main thread: ${error.message}`, 'warn');
    }

    void this.#worker?.terminate();
    this.#worker = null;

    // Builds the worker took and will not answer are built here, so the next build is not held back.
    for (const [id, pending] of this.#pending) {
      this.#pending.delete(id);

      try {
        pending.resolve(this.options.inThread(pending.inputs));
      } catch (failed) {
        pending.reject(failed as Error);
      }
    }
  }
}
