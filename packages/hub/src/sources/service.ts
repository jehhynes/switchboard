import type { FlowEvent, LogLevel, PolledTicket, PullRequestStatus, Settings, Source, SourceSettings, Store, WorkItemStatus } from '@switchboard/core';
import { ADHOC_SOURCE, homeRepo, repoOf, ticketRoot } from '@switchboard/core';
import { ignorePaused } from '../activity.js';
import type { Activity } from '../activity.js';
import { noKind } from '../config.js';
import { listWorktrees } from '../git.js';
import type { Git } from '../git.js';

/** How many failed polls in a row show a source's error (architecture.md § Web page, List header). */
export const POLL_FAILURES_SHOWN = 2;
/** How long a done, link, ticket or handled report waits for the source read that checks it (PRD R10, R52, R83, R85). */
export const REPORT_CHECK_MS = 6_000;
/** How often a window coming to the front reads its pull requests again at most (PRD R92). */
export const PULL_REQUESTS_FOCUS_MS = 30_000;

/** The work item statuses that are not done. */
const OPEN_STATUSES: WorkItemStatus[] = ['triaging', 'unstarted', 'queued', 'setup', 'running', 'awaiting-approval', 'finished', 'blocked', 'failed'];

/** The flow events a source read ends in. */
export type SourceEvent = Extract<FlowEvent, { type: 'poll' | 'poll-failed' | 'worktree-found' }>;

/** What the sources service reads and writes in the store: the on/off states, and the tickets, work items and links its reads concern. */
export type SourceStore = Pick<Store, 'enabledSources' | 'setSourceEnabled' | 'keepSourceStates'> & {
  work: Pick<Store['work'], 'fillHomeRepo' | 'currentTickets' | 'handledTickets' | 'ticketByUrl' | 'reposBySource' | 'openRepos' | 'findTicket' | 'worktreeFor' | 'workItemsWithStatus' | 'linksFor'>;
};

export interface SourcesDeps {
  /** The settings in force; with an invalid file, the previous settings stay in force and `settingsError` says why. */
  config(): { settings: Pick<Settings, 'sources'>; settingsError: string | null };
  store: SourceStore;
  /** Builds a polling source from its settings, or says why it cannot. Null for a source kind Switchboard does not know. */
  makeSource(name: string, settings: SourceSettings): { source: Source } | { error: string } | null;
  git: Git;
  /** The hub's running operations; every source read runs under it. */
  activity: Activity;
  /** Applies a poll, a failed poll or a found worktree to the flow. */
  send(event: SourceEvent): void;
  /** Something the snapshot shows changed outside the flow: a source error or a pull request status. */
  changed(): void;
  now(): number;
  sleep(ms: number): Promise<void>;
  log(line: string, level?: LogLevel): void;
}

/**
 * The sources the operator turned on, built from settings: polls each on its interval, one read at a time per source, drops a read that ends after
 * its source was turned off or rebuilt, leaves out an issue another source stores (PRD R44), and links worktrees by branch after a poll (PRD R25).
 */
export class SourcesService {
  private sources = new Map<string, Source>();
  private errors: Record<string, string> = {};
  /** Each source's failed polls in a row; its error shows from `POLL_FAILURES_SHOWN`. */
  private failures: Record<string, number> = {};
  /** The issues a source left out because another source owns them (PRD R44), each logged once, as `<source> <url>`. */
  private readonly ownersLogged = new Set<string>();
  /** The pull requests of open work items' tickets, by URL, as their sources last read them (PRD R92). */
  private readonly pullRequests = new Map<string, PullRequestStatus>();
  /** When a window's focus last asked for the pull requests again. */
  private pullRequestsAskedAt = Number.NEGATIVE_INFINITY;
  /** The read in flight per source; reads run one at a time, so their results apply in order. */
  private readonly reads = new Map<string, Promise<void>>();
  /** One poll timer per source while started; `restartPolls` replaces them. */
  private timers: NodeJS.Timeout[] = [];
  private started = false;
  /** Set by `stop`, so a queued read does not read a source after the store closes. */
  private stopped = false;

  constructor(private readonly deps: SourcesDeps) {
    this.build();
  }

  /** Starts each source's poll timer and polls each now. */
  start(): void {
    this.started = true;
    this.restartPolls();
  }

  /** Stops the poll timers; a read in flight or queued ends without applying what it read. */
  stop(): void {
    this.started = false;
    this.stopped = true;

    for (const timer of this.timers.splice(0)) {
      clearInterval(timer);
    }
  }

  /** Builds the sources again from the settings in force and restarts their polls. */
  reload(): void {
    this.build();
    this.restartPolls();
  }

  /** Turns a configured source on or off and starts or stops its polls; returns why it could not, or null. */
  setEnabled(name: string, enabled: boolean): string | null {
    if (this.deps.config().settings.sources[name] === undefined || name === ADHOC_SOURCE) {
      return `settings.json has no source named ${name}.`;
    }

    this.deps.store.setSourceEnabled(name, enabled);
    this.reload();
    return null;
  }

  /** Polls every source that is on now and restarts its poll interval, for More Actions' Refresh sources; returns why it could not, or null. */
  pollNow(): string | null {
    if (this.sources.size === 0) {
      const errors = Object.entries(this.errors).map(([name, error]) => `${name}: ${error}`);

      return errors.length > 0 ? errors.join(' ') : 'No source is on. Turn one on in the list header.';
    }

    this.restartPolls();
    return null;
  }

  /** The source built for `name`, or undefined when it is off or could not be built. */
  source(name: string): Source | undefined {
    return this.sources.get(name);
  }

  /** What the snapshot shows of the sources: those that read, each one's error, and the pull requests read. */
  view(): { sources: string[]; sourceErrors: Record<string, string>; pullRequests: Record<string, PullRequestStatus> } {
    return { sources: [...this.sources.keys()], sourceErrors: { ...this.errors }, pullRequests: Object.fromEntries(this.pullRequests) };
  }

  /** Polls the source unless a read of it is in flight. */
  async poll(name: string): Promise<void> {
    const source = this.sources.get(name);

    if (source === undefined || this.reads.has(name)) {
      return;
    }

    await this.readAfter(name, source).catch(ignorePaused);
  }

  /** Polls the source once any read in flight has finished; the tickets it applied, or null when the read failed, was dropped or the source is off. */
  read(name: string): Promise<PolledTicket[] | null> {
    const source = this.sources.get(name);

    return source === undefined ? Promise.resolve(null) : this.readAfter(name, source);
  }

  /** Runs `operation` on the source after any read in flight, as a source read the hub's restart waits for. */
  operation<T>(name: string, operation: () => Promise<T>): Promise<T> {
    const queued = this.reads.get(name) ?? Promise.resolve();
    const read = this.deps.activity.run('a source is being read', () => queued.then(operation));
    const settled: Promise<void> = read.then(
      () => undefined,
      () => undefined,
    );

    this.reads.set(name, settled);
    void settled.then(() => {
      if (this.reads.get(name) === settled) {
        this.reads.delete(name);
      }
    });

    return read;
  }

  /** Whether `source` is still the one built for `name`: not turned off or rebuilt since it was read, and the hub is not stopping. */
  current(name: string, source: Source): boolean {
    return !this.stopped && this.sources.get(name) === source;
  }

  /** The source's assignment of the ticket at `url`; null when it cannot read assignments, an error when it fails or outlasts `REPORT_CHECK_MS`. */
  async assignmentRead(source: Source, url: string, anyBoard = false) {
    if (source.assignmentAt === undefined) return null;
    return Promise.race([
      source.assignmentAt(url, anyBoard).catch((error: unknown) => ({ error: String(error) })),
      this.deps.sleep(REPORT_CHECK_MS).then(() => ({ error: 'The assignment read timed out. Retry the report or poll.' })),
    ]);
  }

  /**
   * The enabled sources, the one that already stores a ticket at `url` first, so an issue on two boards stays with it (PRD R44, R83, R85), or
   * why none may answer: the owner is configured but off, and another source would store the issue a second time.
   */
  byOwner(url: string): { sources: [string, Source][]; owner: string | undefined; refusal: string | null } {
    const owner = this.deps.store.work.ticketByUrl(url)?.source;
    const off = owner !== undefined && this.deps.config().settings.sources[owner] !== undefined && !this.sources.has(owner);

    return {
      sources: [...this.sources].sort(([a], [b]) => Number(b === owner) - Number(a === owner)),
      owner,
      refusal: off ? `${url} belongs to ${owner}, which is off. Turn it on in the header.` : null,
    };
  }

  /** A page came to the front: the pull requests are read again, at most every `PULL_REQUESTS_FOCUS_MS` (PRD R92). */
  refreshPullRequests(): void {
    const now = this.deps.now();

    if (now - this.pullRequestsAskedAt < PULL_REQUESTS_FOCUS_MS || this.stopped) {
      return;
    }

    this.pullRequestsAskedAt = now;

    for (const [name, source] of this.sources) {
      void this.operation(name, () => this.readPullRequests(name, source))
        .catch(ignorePaused)
        .catch((error: unknown) => this.deps.log(`action failed: ${String(error)}`, 'error'));
    }
  }

  /** Links worktrees by branch name in the root of each repository with open tickets in the source; a source without `keyOfBranch` has none (PRD R25). */
  async findWorktrees(name: string): Promise<void> {
    const source = this.sources.get(name);

    if (source !== undefined) {
      await this.linkWorktrees(name, source);
    }
  }

  private async linkWorktrees(name: string, source: Source): Promise<void> {
    const keyOfBranch = source.keyOfBranch?.bind(source);

    if (keyOfBranch === undefined) {
      return;
    }

    const settings = this.deps.config().settings;
    const stored = this.deps.store.work.reposBySource();
    const repos = [...new Set([homeRepo(settings.sources[name]), ...this.deps.store.work.openRepos(name).map((repo) => repoOf(settings, { source: name, repo }))])];

    for (const repo of repos) {
      await this.findWorktreesIn(name, keyOfBranch, repo, stored);
    }
  }

  private async findWorktreesIn(name: string, keyOfBranch: NonNullable<Source['keyOfBranch']>, repo: string, stored: Record<string, string[]>): Promise<void> {
    const root = ticketRoot(this.deps.config().settings, { source: name, repo, repoRoot: '' }, stored);
    const worktrees = 'error' in root ? null : await listWorktrees(root.root, this.deps.git);

    for (const worktree of worktrees ?? []) {
      const key = worktree.branch === null ? null : keyOfBranch(worktree.branch, repo);
      const ticket = key === null ? null : this.deps.store.work.findTicket(name, key);

      // The flow links only a ticket without a worktree, and each event rebuilds the views, so a linked ticket gets none.
      if (key !== null && ticket !== null && this.deps.store.work.worktreeFor(ticket.id) === null) {
        this.deps.send({ type: 'worktree-found', source: name, sourceKey: key, path: worktree.path, branch: worktree.branch! });
      }
    }
  }

  private build(): void {
    const { settings, settingsError } = this.deps.config();

    this.sources.clear();
    this.errors = {};
    this.failures = {};

    // Only a valid file lists the configured sources; with an invalid one the previous settings stay in force.
    if (settingsError === null) {
      this.deps.store.keepSourceStates(Object.keys(settings.sources));

      // Tickets stored before tickets recorded their repository are the home repository's, which the file cannot change from now on (PRD R44).
      for (const [name, source] of Object.entries(settings.sources)) {
        const home = homeRepo(source);

        if (home !== '') {
          this.deps.store.work.fillHomeRepo(name, home);
        }
      }
    }

    const enabled = this.deps.store.enabledSources();

    for (const [name, source] of Object.entries(settings.sources)) {
      if (!enabled.has(name) || name === ADHOC_SOURCE) {
        continue;
      }

      const made = this.deps.makeSource(name, source);

      if (made === null) {
        this.errors[name] = noKind(source.kind);
      } else if ('error' in made) {
        this.errors[name] = made.error;
      } else {
        this.sources.set(name, made.source);
      }
    }
  }

  private restartPolls(): void {
    if (!this.started) {
      return;
    }

    for (const timer of this.timers.splice(0)) {
      clearInterval(timer);
    }

    for (const name of this.sources.keys()) {
      const seconds = this.deps.config().settings.sources[name]!.pollIntervalSeconds;

      this.timers.push(setInterval(() => this.pollScheduled(name), seconds * 1000));
      this.pollScheduled(name);
    }
  }

  /** A timer's poll; what fails after the poll applied, such as a pull request read, is logged. */
  private pollScheduled(name: string): void {
    void this.poll(name).catch((error: unknown) => this.deps.log(`${name}: poll failed: ${String(error)}`, 'error'));
  }

  private readAfter(name: string, source: Source): Promise<PolledTicket[] | null> {
    return this.operation(name, () => this.readSource(name, source));
  }

  /** Polls the source and applies the result; null when the read failed. */
  private async readSource(name: string, source: Source): Promise<PolledTicket[] | null> {
    // A queued read can start after the hub stopped or the source was turned off.
    if (!this.current(name, source)) {
      return null;
    }

    const store = this.deps.store;
    let result: Awaited<ReturnType<Source['poll']>>;
    // A poll that throws fails like one that returns an error.
    try {
      result = await source.poll(store.work.currentTickets(name));
    } catch (error) {
      result = { error: error instanceof Error ? error.message : String(error) };
    }
    const assignments: NonNullable<Extract<SourceEvent, { type: 'poll' }>['assignments']> = [];
    if (!('error' in result)) {
      for (const ticket of store.work.handledTickets(name)) {
        const assignment = await this.assignmentRead(source, ticket.url, true);
        if (assignment === null || 'error' in assignment) {
          const error = assignment === null ? `The ${name} source cannot read the assignment of ${ticket.ref}.` : assignment.error;
          if (this.sources.get(name) === source) {
            this.pollFailed(name, error);
          }
          return null;
        }
        assignments.push({ ticketId: ticket.id, expectedKey: ticket.handledAssignmentKey!, key: assignment.assignmentKey });
        const polled = result.tickets.find((entry) => entry.sourceKey === ticket.sourceKey);
        if (polled !== undefined) polled.assigned = assignment.assigned;
        else result.tickets.push({ sourceKey: ticket.sourceKey, ref: assignment.ticket.ref, repo: assignment.ticket.repo, title: assignment.ticket.title, url: assignment.ticket.url, sourceId: ticket.sourceId, assigned: assignment.assigned, pool: false, sortAt: ticket.sortAt, enteredAt: null });
      }
    }

    // The operator turned the source off while it was read; its result would show an error or tickets of a source that is off.
    if (this.sources.get(name) !== source) {
      return null;
    }

    if ('error' in result) {
      this.pollFailed(name, result.error);
      return null;
    }

    // An issue on two boards belongs to the source that stored it first (PRD R44). Checked after the last await, so another source's poll
    // cannot store the issue between this check and this poll's event. It is logged once per issue, not shown, since nothing needs doing.
    result.tickets = result.tickets.filter((entry) => {
      const owner = entry.url === '' ? null : store.work.ticketByUrl(entry.url);

      if (owner !== null && owner.source !== name) {
        if (!this.ownersLogged.has(`${name} ${entry.url}`)) {
          this.ownersLogged.add(`${name} ${entry.url}`);
          this.deps.log(`${name}: ${entry.url} belongs to ${owner.source}, so ${name} leaves it out.`);
        }

        return false;
      }

      return true;
    });

    delete this.errors[name];
    delete this.failures[name];
    this.deps.send({ type: 'poll', source: name, tickets: result.tickets, assignments });
    await this.linkWorktrees(name, source);
    await this.readPullRequests(name, source);

    return result.tickets;
  }

  /**
   * A failed poll: the flow hears of each, and its error shows from the `POLL_FAILURES_SHOWN`th in a row, so a failure the next poll clears
   * never shows; the first is logged.
   */
  private pollFailed(name: string, error: string): void {
    const failures = (this.failures[name] ?? 0) + 1;

    this.failures[name] = failures;

    if (failures >= POLL_FAILURES_SHOWN) {
      this.errors[name] = error;
    } else {
      this.deps.log(`${name}: poll failed; shown if the next poll fails too: ${error}`, 'warn');
    }

    this.deps.send({ type: 'poll-failed', source: name, error });
  }

  /**
   * Reads the pull requests linked to tickets that have a work item not done (PRD R92), whatever their source, skipping one it last read as merged or
   * closed, in the source's poll; a failed read keeps what was read before.
   */
  private async readPullRequests(name: string, source: Source): Promise<void> {
    if (source.pullRequests === undefined) {
      return;
    }

    const work = this.deps.store.work;
    // Every work item not done, of any source, since a Zoho or ad hoc ticket can link a GitHub pull request too.
    const tickets = new Set(OPEN_STATUSES.flatMap((status) => work.workItemsWithStatus(status)).map((item) => item.ticketId));
    const urls = [...tickets]
      .flatMap((ticketId) => work.linksFor(ticketId).map((link) => link.target))
      .filter((url) => /^https:\/\/github\.com\/[^/]+\/[^/]+\/pull\/\d+\/?$/i.test(url) && !['merged', 'closed'].includes(this.pullRequests.get(url)?.state ?? ''));

    if (urls.length === 0) {
      return;
    }

    const result = await source.pullRequests(urls);

    if ('error' in result) {
      this.deps.log(`${name}: pull requests not read: ${result.error}`, 'warn');
      return;
    }

    for (const [url, status] of Object.entries(result.statuses)) {
      this.pullRequests.set(url, status);
    }

    this.deps.changed();
  }
}
