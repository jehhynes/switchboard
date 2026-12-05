import { mkdirSync, statSync, watch } from 'node:fs';
import type { FSWatcher } from 'node:fs';
import { basename, join } from 'node:path';
import { pruneMarkers } from './install.js';

/** How often the markers are read when no watch event came. */
export const MARKER_MS = 5_000;
/** How long a marker change waits for the hook's other writes before the markers are read. */
export const MARKER_SETTLE_MS = 50;
/** How long the watch waits to watch the activity folder again after it failed or the folder was removed. */
export const MARKER_WATCH_RETRY_MS = 1_000;
/** How often the activity markers of sessions the store does not know are deleted, besides at the start. */
export const MARKER_PRUNE_MS = 24 * 60 * 60 * 1000;

/** The ports watching and pruning the hooks' activity markers use. */
export interface MarkerWatchPorts {
  /** The Switchboard folder, whose `activity` folder holds the markers. */
  switchboardFolder: string;
  /** The native session IDs of every session the store holds. */
  nativeSessionIds(): Set<string>;
  /** Reads the markers and sends what changed. */
  read(): void;
  /** Whether the timers and the watch read and prune now; while not, a marker written waits for the next timed read. */
  active(): boolean;
  /** How often the prune runs after the start; `MARKER_PRUNE_MS` by default, shorter in tests. */
  pruneMs?: number;
  log(line: string, level?: 'warn'): void;
}

/** Reads the hooks' activity markers soon after a hook writes one, and on a timer as a fallback, and deletes old markers of unknown sessions. */
export class MarkerWatch {
  #timers: NodeJS.Timeout[] = [];
  #watcher: FSWatcher | null = null;
  #read: NodeJS.Timeout | null = null;
  #retry: NodeJS.Timeout | null = null;
  #failed = false;

  constructor(private readonly ports: MarkerWatchPorts) {}

  open(): void {
    this.#timers.push(setInterval(() => this.ports.active() && this.ports.read(), MARKER_MS), setInterval(() => this.ports.active() && this.prune(), this.ports.pruneMs ?? MARKER_PRUNE_MS));
    this.prune();
    this.#watch();
  }

  /** Stops the timers and the watch. */
  close(): void {
    for (const timer of this.#timers.splice(0)) {
      clearInterval(timer);
    }

    this.#watcher?.close();
    this.#watcher = null;
    clearTimeout(this.#read ?? undefined);
    this.#read = null;
    clearTimeout(this.#retry ?? undefined);
    this.#retry = null;
  }

  /** Deletes week-old activity markers of sessions the store does not hold, so the folder the marker reads list stays small (mechanics M165). */
  prune(): void {
    const known = this.ports.nativeSessionIds();
    // File times come from the wall clock, so an injected clock does not apply.
    const { removed, failed } = pruneMarkers(this.ports.switchboardFolder, (id) => known.has(id), Date.now());

    if (removed > 0 || failed > 0) {
      this.ports.log(`removed ${removed} activity markers a week old of sessions the store does not hold${failed > 0 ? `; ${failed} could not be removed` : ''}`);
    }
  }

  /** Reads the markers soon after a hook writes one; the `MARKER_MS` timer stays as a fallback. */
  #watch(): void {
    const dir = join(this.ports.switchboardFolder, 'activity');
    const rearm = (reason: string) => {
      this.#watcher?.close();
      this.#watcher = null;

      if (!this.#failed) {
        this.ports.log(`marker watch stopped: ${reason}`, 'warn');
        this.#failed = true;
      }

      // `close` clears the timers; a watcher that fails after it is not re-armed.
      if (this.#timers.length > 0 && this.#retry === null) {
        this.#retry = setTimeout(() => {
          this.#retry = null;
          this.#watch();
        }, MARKER_WATCH_RETRY_MS);
      }
    };

    // Windows keeps firing on a removed folder without an error, and a watch does not follow a folder made again at the same path.
    // Linux names the folder itself in the event for its removal, and may give a folder made again at once the same inode.
    const folderId = () => statSync(dir, { bigint: true, throwIfNoEntry: false })?.ino ?? null;

    try {
      mkdirSync(dir, { recursive: true });
      const id = folderId();
      const watcher = watch(dir, (_event, name) => {
        if (watcher !== this.#watcher) {
          return;
        }

        try {
          if (name === basename(dir) || folderId() !== id) {
            rearm('the activity folder was removed or replaced');
            return;
          }
        } catch (error) {
          rearm((error as Error).message);
          return;
        }

        this.#read ??= setTimeout(() => {
          this.#read = null;

          if (this.ports.active()) {
            this.ports.read();
          }
        }, MARKER_SETTLE_MS);
      });
      watcher.on('error', (error) => watcher === this.#watcher && rearm(error.message));
      this.#watcher = watcher;
      this.#failed = false;
    } catch (error) {
      rearm((error as Error).message);
    }
  }
}
