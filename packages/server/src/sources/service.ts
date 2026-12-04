import type { AssignmentLookup, FlowEvent, LogLevel, PolledTicket, Settings, Source, SourceSettings, Store } from '@switchboard/core';
import { defaultRepository, repoOf, ticketRoot } from '@switchboard/core';
import { ignorePaused } from '../activity.js';
import type { Activity } from '../activity.js';
import { noKind } from './plugins.js';
import { listWorktrees } from '../git/worktrees.js';
import type { Git } from '../git/command.js';
import { pollResult } from './poll.js';

/** How many failed polls in a row show a source's error (architecture.md § Web page, List header). */
export const POLL_FAILURES_SHOWN = 2;
/** How long a done, link, ticket or handled report waits for the source read that checks it (PRD R10, R52, R83, R85). */
export const REPORT_CHECK_MS = 6_000;
/** The flow events a source read ends in. */
export type SourceEvent = Extract<FlowEvent, { type: 'poll' | 'poll-failed' | 'worktree-found' }>;

/** What the sources service reads and writes in the store: the on/off states, and the tickets and worktrees its reads concern. */
export type SourceStore = Pick<Store, 'enabledSources' | 'setSourceEnabled' | 'keepSourceStates'> & {
  work: Pick<Store['work'], 'fillDefaultRepository' | 'currentTickets' | 'handledTickets' | 'ticketByUrl' | 'reposBySource' | 'openRepos' | 'findTicket' | 'worktreeFor'>;
};

export interface SourcesDeps {
  /** The settings in force; with an invalid file, the previous settings stay in force and `settingsError` says why. */
  config(): { settings: Pick<Settings, 'sources'>; settingsError: string | null };
  store: SourceStore;
  /** Builds a polling source from its settings, or says why it cannot. Null for a source kind Switchboard does not know. */
  makeSource(name: string, settings: SourceSettings): { source: Source } | { error: string } | null;
  git: Git;
  /** The server's running operations; every source read runs under it. */
  activity: Activity;
  /** Applies a poll, a failed poll or a found worktree to the flow. */
  send(event: SourceEvent): void;
  /** A poll applied its tickets, so the links of open work items may have changed. */
  polled(): void;
  /** A source toggle succeeded; reconsider queued work and publish the new state. */
  enabledChanged(): void;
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
    if (this.deps.config().settings.sources[name] === undefined) {
      return `settings.json has no source named ${name}.`;
    }

    this.deps.store.setSourceEnabled(name, enabled);
    this.reload();
    this.deps.enabledChanged();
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

  /** The sources the operator turned on in the list's header (PRD R3). */
  enabled(): Set<string> {
    return this.deps.store.enabledSources();
  }

  /** Looks up an open ticket through its owner first, with a deadline for each source (PRD R83). */
  async ticketAt(url: string) {
    const { sources, refusal } = this.byOwner(url);
    if (refusal !== null) return { error: refusal };
    for (const [name, source] of sources) {
      const lookup = source.ticketAt === undefined ? null : await Promise.race([source.ticketAt(url).catch((error: unknown) => ({ error: String(error) })), this.deps.sleep(REPORT_CHECK_MS).then(() => ({ error: `${name} did not answer within ${REPORT_CHECK_MS / 1000} seconds.` }))]);
      if (lookup === null) continue;
      if ('error' in lookup) return { error: lookup.error };
      if (!lookup.ticket.open) return { error: `${lookup.ticket.ref} is closed.` };
      return { source: name, reader: source, ticket: lookup.ticket };
    }
    return { error: `No enabled source has ${url} on its board.` };
  }

  /** Reads an assignment and applies it before the next read of that source, refusing a changed source (PRD R85). */
  async withAssignment<T>(url: string, apply: (name: string, lookup: Exclude<AssignmentLookup, { error: string }>) => T): Promise<{ value: T } | { error: string }> {
    const { sources, owner, refusal } = this.byOwner(url);
    if (refusal !== null) return { error: refusal };
    for (const [name, source] of sources) {
      const result = await this.operation(name, async () => {
        // The owning source reads any board, so a registered issue that left its board can still be released.
        const lookup = await this.assignmentRead(source, url, name === owner);
        if (lookup === null) return null;
        if ('error' in lookup) return { error: lookup.error };
        if (!this.current(name, source)) return { error: `The ${name} source changed during the lookup. Retry the report.` };
        return { value: apply(name, lookup) };
      });
      if (result !== null) return result;
    }
    return { error: `No enabled source has ${url} on its board.` };
  }

  /** The source built for `name`, or undefined when it is off or could not be built. */
  source(name: string): Source | undefined {
    return this.sources.get(name);
  }

  /** What the snapshot shows of the sources: those that read and each one's error. */
  view(): { sources: string[]; sourceErrors: Record<string, string> } {
    return { sources: [...this.sources.keys()], sourceErrors: { ...this.errors } };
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

  /** Runs `operation` on the source after any read in flight, as a source read the server's restart waits for. */
  private operation<T>(name: string, operation: () => Promise<T>): Promise<T> {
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

  /** Whether `source` is still the one built for `name`: not turned off or rebuilt since it was read, and the server is not stopping. */
  private current(name: string, source: Source): boolean {
    return !this.stopped && this.sources.get(name) === source;
  }

  /** The source's assignment of the ticket at `url`; null when it cannot read assignments, an error when it fails or outlasts `REPORT_CHECK_MS`. */
  private async assignmentRead(source: Source, url: string, anyBoard = false) {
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
  private byOwner(url: string): { sources: [string, Source][]; owner: string | undefined; refusal: string | null } {
    const owner = this.deps.store.work.ticketByUrl(url)?.source;
    const off = owner !== undefined && this.deps.config().settings.sources[owner] !== undefined && !this.sources.has(owner);

    return {
      sources: [...this.sources].sort(([a], [b]) => Number(b === owner) - Number(a === owner)),
      owner,
      refusal: off ? `${url} belongs to ${owner}, which is off. Turn it on in the header.` : null,
    };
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
    const repos = [...new Set([defaultRepository(settings.sources[name]), ...this.deps.store.work.openRepos(name).map((repo) => repoOf(settings, { source: name, repo }))])];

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

      // Tickets stored before tickets recorded their repository are the default repository's, which the file cannot change from now on (PRD R44).
      for (const [name, source] of Object.entries(settings.sources)) {
        const sourceRepository = defaultRepository(source);

        if (sourceRepository !== '') {
          this.deps.store.work.fillDefaultRepository(name, sourceRepository);
        }
      }
    }

    const enabled = this.deps.store.enabledSources();

    for (const [name, source] of Object.entries(settings.sources)) {
      if (!enabled.has(name)) {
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

  /** A timer's poll; what fails after the poll applied, such as linking worktrees, is logged. */
  private pollScheduled(name: string): void {
    void this.poll(name).catch((error: unknown) => this.deps.log(`${name}: poll failed: ${String(error)}`, 'error'));
  }

  private readAfter(name: string, source: Source): Promise<PolledTicket[] | null> {
    return this.operation(name, () => this.readSource(name, source));
  }

  /** Polls the source and applies the result; null when the read failed. */
  private async readSource(name: string, source: Source): Promise<PolledTicket[] | null> {
    // A queued read can start after the server stopped or the source was turned off.
    if (!this.current(name, source)) {
      return null;
    }

    const store = this.deps.store;
    let result: Awaited<ReturnType<Source['poll']>>;
    // A poll that throws fails like one that returns an error.
    try {
      const parsed = pollResult.parse(await source.poll(store.work.currentTickets(name)));
      result = 'error' in parsed ? { error: `Invalid source poll: ${parsed.error}` } : parsed.value;
    } catch (error) {
      result = { error: error instanceof Error ? error.message : String(error) };
    }
    const assignments: NonNullable<Extract<SourceEvent, { type: 'poll' }>['assignments']> = [];
    // A copy, so the source's result is not changed.
    let tickets = 'error' in result ? [] : [...result.tickets];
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
        const at = tickets.findIndex((entry) => entry.sourceKey === ticket.sourceKey);
        if (at !== -1) tickets[at] = { ...tickets[at]!, assigned: assignment.assigned };
        else tickets.push({ sourceKey: ticket.sourceKey, ref: assignment.ticket.ref, ...(assignment.ticket.number === undefined ? {} : { number: assignment.ticket.number }), repo: assignment.ticket.repo, title: assignment.ticket.title, url: assignment.ticket.url, sourceId: ticket.sourceId, assigned: assignment.assigned, pool: false, sortAt: ticket.sortAt, enteredAt: null });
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
    tickets = tickets.filter((entry) => {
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
    this.deps.send({ type: 'poll', source: name, tickets, assignments });
    await this.linkWorktrees(name, source);
    this.deps.polled();

    return tickets;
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
}
