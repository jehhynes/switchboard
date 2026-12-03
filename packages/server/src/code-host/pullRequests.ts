import type { CodeHost, LogLevel, PullRequestStatus, PullRequestsResult, Registry, Store, WorkItemStatus } from '@switchboard/core';
import { isPullRequest, linkKey, linkKinds } from '@switchboard/core/linkKinds';
import type { LinkKind } from '@switchboard/core/linkKinds';
import { ignorePaused } from '../activity.js';
import type { Activity } from '../activity.js';

/** How often a window coming to the front reads the pull requests again at most (PRD R92). */
export const PULL_REQUESTS_FOCUS_MS = 30_000;

/** How long one code host's read may take before it counts as failed, so a host that never answers does not hold later reads or the restart. */
export const PULL_REQUESTS_DEADLINE_MS = 120_000;

/** The work item statuses that are not done; a record, so a new status fails the build until it is listed here. */
const OPEN: Record<Exclude<WorkItemStatus, 'done'>, true> = {
  triaging: true,
  unstarted: true,
  queued: true,
  setup: true,
  running: true,
  'awaiting-approval': true,
  finished: true,
  blocked: true,
  failed: true,
};
const OPEN_STATUSES = Object.keys(OPEN) as WorkItemStatus[];

export interface PullRequestStatusDeps {
  /** The registered code hosts; each pull request is read from the first that recognises it. */
  codeHosts: readonly CodeHost[];
  /** The link kinds that tell a pull request and its canonical key; those the composition root registered when omitted. */
  linkKinds?: Registry<LinkKind>;
  store: { work: Pick<Store['work'], 'workItemsWithStatus' | 'linksFor'> };
  /** The server's running operations; every read runs under it. */
  activity: Activity;
  /** A pull request status the snapshot shows changed. */
  changed(): void;
  now(): number;
  log(line: string, level?: LogLevel): void;
  /** How long one code host's read may take; `PULL_REQUESTS_DEADLINE_MS` when omitted. */
  deadlineMs?: number;
}

/**
 * The status of the pull requests linked to tickets that have a work item not done, whatever the ticket's source, read from their code hosts
 * (PRD R92) and kept in memory by each link's canonical key.
 */
export class PullRequestStatuses {
  private readonly statuses = new Map<string, PullRequestStatus>();
  /** When a window's focus last asked for the pull requests again. */
  private askedAt = Number.NEGATIVE_INFINITY;
  /** Set while a read runs; `again` asks it to read once more when it ends, so a link added meanwhile is read. */
  private reading = false;
  private again = false;
  private stopped = false;

  constructor(private readonly deps: PullRequestStatusDeps) {}

  /** The statuses read, by the link's canonical key. */
  view(): Record<string, PullRequestStatus> {
    return Object.fromEntries(this.statuses);
  }

  /** Reads the pull requests again, after the read in flight when there is one. */
  read(): void {
    if (this.stopped) {
      return;
    }

    if (this.reading) {
      this.again = true;
      return;
    }

    let started = false;

    this.reading = true;
    void this.deps.activity
      .run('pull requests are being read', async () => {
        started = true;

        // Cleared as the loop decides to end, so a read asked for from then on starts its own.
        try {
          do {
            this.again = false;
            await this.readAll();
          } while (this.again && !this.stopped);
        } finally {
          this.reading = false;
        }
      })
      .catch(ignorePaused)
      .catch((error: unknown) => this.deps.log(`pull requests not read: ${String(error)}`, 'error'))
      .finally(() => {
        // A paused server refused the read before it ran.
        if (!started) {
          this.reading = false;
        }
      });
  }

  /** A page came to the front: the pull requests are read again, at most every `PULL_REQUESTS_FOCUS_MS` (PRD R92). */
  refresh(): void {
    const now = this.deps.now();

    if (now - this.askedAt < PULL_REQUESTS_FOCUS_MS) {
      return;
    }

    this.askedAt = now;
    this.read();
  }

  /** Stops reading; a read in flight applies nothing. */
  stop(): void {
    this.stopped = true;
  }

  /** Reads each code host's pull requests, skipping one last read as merged or closed; a failed read keeps what was read before. */
  private async readAll(): Promise<void> {
    const work = this.deps.store.work;
    const kinds = this.deps.linkKinds ?? linkKinds;
    const tickets = new Set(OPEN_STATUSES.flatMap((status) => work.workItemsWithStatus(status)).map((item) => item.ticketId));
    const keys = new Set(
      [...tickets]
        .flatMap((ticketId) => work.linksFor(ticketId).map((link) => link.target))
        .filter((url) => isPullRequest(url, kinds))
        .map((url) => linkKey(url, kinds))
        .filter((key) => !['merged', 'closed'].includes(this.statuses.get(key)?.state ?? '')),
    );
    const byHost = new Map<CodeHost, string[]>();

    for (const key of keys) {
      const host = this.deps.codeHosts.find((one) => one.repositoryOf(key) !== null);

      if (host !== undefined) {
        byHost.set(host, [...(byHost.get(host) ?? []), key]);
      }
    }

    for (const [host, urls] of byHost) {
      const result = await this.readHost(host, urls);

      if (this.stopped) {
        return;
      }

      if ('error' in result) {
        this.deps.log(`pull requests not read: ${result.error}`, 'warn');
        continue;
      }

      for (const [url, status] of Object.entries(result.statuses)) {
        this.statuses.set(linkKey(url, kinds), status);
      }

      this.deps.changed();
    }
  }

  /** One code host's read, failed when it throws or does not answer by the deadline; a late answer is dropped. */
  private async readHost(host: CodeHost, urls: string[]): Promise<PullRequestsResult> {
    const deadlineMs = this.deps.deadlineMs ?? PULL_REQUESTS_DEADLINE_MS;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<PullRequestsResult>((resolve) => {
      timer = setTimeout(() => resolve({ error: `the code host did not answer within ${deadlineMs / 1000} seconds` }), deadlineMs);
    });

    try {
      return await Promise.race([host.pullRequests(urls).catch((error: unknown) => ({ error: error instanceof Error ? error.message : String(error) })), late]);
    } finally {
      clearTimeout(timer);
    }
  }
}
