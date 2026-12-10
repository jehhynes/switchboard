import type { CodeHost } from '@volant/domain/contract/codeHost';
import type { LinkState } from '@volant/domain/contract/linkKind';
import type { LogLevel } from '@volant/domain/contract/log';

/** How long a read state is shown before it is read again. */
export const FRESH_MS = 5 * 60_000;
/** How often shown links are checked for a stale state. */
export const TICK_MS = 60_000;

export interface LinkStatesDeps {
  codeHosts: readonly CodeHost[];
  /** The canonical URLs of the pull request and issue links the list shows now. */
  shown(): readonly string[];
  /** Whether a page is open; with none, nothing is read. */
  active(): boolean;
  /** Asks for a new build of the views after a state changed. */
  changed(): void;
  now(): number;
  log(line: string, level?: LogLevel): void;
}

/**
 * The states of the pull requests and issues the list shows, read from their code hosts so their links are coloured by state: each link not
 * read yet or read `FRESH_MS` ago, while a page is open. A link whose repository cannot be read keeps its last state and is tried again
 * `FRESH_MS` later.
 */
export class LinkStates {
  private readonly read = new Map<string, { state: LinkState | null; at: number }>();
  private reading: Promise<void> | null = null;
  private again = false;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly deps: LinkStatesDeps) {}

  /** The states read, by canonical URL. */
  entries(): Array<[string, LinkState]> {
    return [...this.read].flatMap(([url, { state }]) => (state === null ? [] : [[url, state] as [string, LinkState]]));
  }

  start(): void {
    this.timer ??= setInterval(() => void this.refresh(), TICK_MS);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  /** Reads the shown links' states that are due; a call during a read runs once more after it, so a link shown meanwhile is not missed. */
  refresh(): Promise<void> {
    if (this.reading !== null) {
      this.again = true;
      return this.reading;
    }

    this.reading = this.readDue().finally(() => {
      this.reading = null;

      if (this.again) {
        this.again = false;
        void this.refresh();
      }
    });

    return this.reading;
  }

  private async readDue(): Promise<void> {
    if (!this.deps.active()) {
      return;
    }

    const now = this.deps.now();
    const shown = new Set(this.deps.shown());

    // A link no longer shown is forgotten, so the map holds only the list's links.
    for (const url of this.read.keys()) {
      if (!shown.has(url)) this.read.delete(url);
    }

    let changed = false;

    for (const host of this.deps.codeHosts) {
      if (host.states === undefined) {
        continue;
      }

      const due = [...shown].filter((url) => host.repositoryOf(url) !== null && now - (this.read.get(url)?.at ?? -Infinity) >= FRESH_MS);

      if (due.length === 0) {
        continue;
      }

      const answer = await host.states(due);

      for (const reason of new Set(Object.values(answer.unread))) {
        this.deps.log(`Could not read link states from ${host.label}: ${reason}`, 'warn');
      }

      for (const url of due) {
        // An unread link keeps its last state until the next read.
        const state = url in answer.unread ? (this.read.get(url)?.state ?? null) : (answer.states[url] ?? null);

        changed ||= (this.read.get(url)?.state ?? null) !== state;
        this.read.set(url, { state, at: now });
      }
    }

    if (changed) {
      this.deps.changed();
    }
  }
}
