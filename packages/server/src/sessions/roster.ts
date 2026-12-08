import type { FlowEvent } from '@switchboard/core/transitions/flow';
import type { SessionQueries } from '@switchboard/core/db/sessions';
import type { WorkQueries } from '@switchboard/core/db/work';
import type { IdentityChange, ObservedSession, Observations, ProviderKind } from '@switchboard/domain/contract/provider';
import type { LogLevel } from '@switchboard/domain/contract/log';
import type { Session } from '@switchboard/domain/model';
import type { StopSession } from '@switchboard/domain/transitions/sessionStop';
import type { Registry } from '@switchboard/shared/registry';
import { MESSAGES } from '@switchboard/core/transitions/flow';
import { ignorePaused } from '../activity.js';
import type { Activity, Track } from '../activity.js';
import type { SourcesService } from '../sources/service.js';
import type { HeldSessions } from './heldSessions.js';
import { ENDING, ENDS } from './lanes.js';
import type { SessionLanes } from './lanes.js';
import type { SessionStarts } from './sessionStarts.js';

/** How often the roster is read while any session has started. */
export const ROSTER_MS = 30_000;

/** What reading the session roster reaches. */
export interface RosterDeps {
  sessions: Pick<SessionQueries, 'session' | 'startedSessions' | 'activeSessions'>;
  work: Pick<WorkQueries, 'workItem' | 'ticket'>;
  providers: Pick<Registry<Pick<ProviderKind, 'observe' | 'stopTarget'>>, 'get' | 'all'>;
  starts: Pick<SessionStarts, 'retry' | 'reconcile'>;
  lanes: Pick<SessionLanes, 'readCheck' | 'pending'>;
  held: Pick<HeldSessions, 'read' | 'idleRead'>;
  sources: Pick<SourcesService, 'findWorktrees'>;
  activity: Pick<Activity, 'run'>;
  track: Track;
  send(event: FlowEvent): void;
  /** Runs a release's stop, as the flow runs a stop action. */
  stop(action: StopSession): Promise<void>;
  /** Whether the server stopped, so a read in flight sends nothing more. */
  stopped(): boolean;
  log(line: string, level?: LogLevel): void;
}

/**
 * Whether a read of `asked`, the session as the store held it when the read was asked, may still apply: its lane's check (`SessionLanes.readCheck`)
 * passes, and since then it has not gone, ended or taken another launch, as by a Stop, Delete or a resume.
 */
function stillAsked(check: () => boolean, now: Session | null, asked: Session): boolean {
  return check() && now !== null && (now.launchId ?? null) === (asked.launchId ?? null) && !(now.state === 'ended' && asked.state !== 'ended');
}

/** Reads the providers' rosters and hook markers into the flow, one read at a time (PRD R43, R94, R95). */
export class Roster {
  /** The read in flight; reads run one at a time, so an older result never overwrites a newer one. */
  private reading: Promise<void> | null = null;
  /** A read was asked for while one ran, so it runs again once that read finishes. */
  private again = false;
  /** A read has retried the releases a stopped server left. */
  private releasesRead = false;
  /** Each provider's read in progress, which its next read waits for. */
  private readonly observing = new Map<string, Promise<void>>();

  /** The timer that reads the roster every `ROSTER_MS`. */
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly deps: RosterDeps) {}

  /** Reads the roster every `ROSTER_MS` until `stop`. */
  start(): void {
    this.timer ??= setInterval(() => void this.read(), ROSTER_MS);
  }

  stop(): void {
    clearInterval(this.timer ?? undefined);
    this.timer = null;
  }

  /** Reads the roster, or joins the read in flight and repeats it once that read finishes, because it may predate the request. */
  read(): Promise<void> {
    if (this.reading !== null) {
      this.again = true;
      return this.reading;
    }

    this.reading = this.deps.activity
      .run('the session roster is being read', async () => {
        do {
          this.again = false;
          await this.readSessions();
          if (!this.deps.stopped()) await this.deps.held.read();
        } while (this.again);
      })
      .catch(ignorePaused)
      .finally(() => {
        this.reading = null;
      });

    return this.reading;
  }

  /**
   * The provider's read of the given sessions, after its reads already asked, so two never overlap and an older answer never overwrites a newer
   * one's state, such as Codex's cached turn state; null for a provider not registered.
   */
  observe(provider: string, sessions: Session[]): Promise<Observations | null> {
    const kind = this.deps.providers.get(provider);

    if (kind === undefined) {
      return Promise.resolve(null);
    }

    const checks = new Map(sessions.map((session) => [session.id, this.deps.lanes.readCheck(session.id)]));
    // Decided when the provider is asked, since a stop can run while the read waits, as behind an earlier read or worktree discovery: a
    // session whose late start a stop ran for, or that ended, went or took another launch since it was read from the store, stays as it is, so
    // the read never holds what the stop ended.
    const ask = async (): Promise<Observations> => {
      const left = sessions.filter((session) => !stillAsked(checks.get(session.id)!, this.deps.sessions.session(session.id), session)).map((session) => session.id);
      const asked = sessions.filter((session) => !left.includes(session.id));
      const read = asked.length > 0 ? await kind.observe(asked) : { sessions: [], identities: [], lost: [], idle: [], idleSince: {}, unobserved: [] };

      return left.length === 0 ? read : { ...read, unobserved: [...read.unobserved, ...left] };
    };
    const before = this.observing.get(provider);
    const read = before === undefined ? ask() : before.then(ask);
    const done = read.then(
      () => {},
      () => {},
    );

    this.observing.set(provider, done);
    void done.then(() => this.observing.get(provider) === done && this.observing.delete(provider));
    return read;
  }

  /** Links a worktree a setup session created without reporting it, before its end decides the setup (PRD R25). */
  async findSetupWorktrees(): Promise<void> {
    const { sessions, work } = this.deps;
    const names = new Set(
      sessions
        .activeSessions()
        .filter((session) => session.kind === 'setup')
        .map((session) => work.ticket(work.workItem(session.workItemId)!.ticketId)!.source),
    );

    for (const name of names) {
      await this.deps.sources.findWorktrees(name);
    }
  }

  private async readSessions(): Promise<void> {
    const { sessions: store, lanes } = this.deps;
    // Awaited only when a start is unsettled, so a read with none reaches the runners in the same tick.
    const retried = this.deps.starts.retry();

    if (retried !== null) await retried;
    if (this.deps.stopped()) return;

    // A session being resumed has no launch the read could tell its new process by, so the read leaves it to the next one (PRD R95); one whose
    // late start a stop ran for is left to that stop and start (SessionLanes.readCheck).
    const started = store.startedSessions();
    const checks = new Map(started.map((session) => [session.id, lanes.readCheck(session.id)]));
    const sessions = started.filter((session) => checks.get(session.id)!());

    if (sessions.length === 0) {
      return;
    }

    // Worktree discovery runs first, so the hook markers the roster read takes in are as fresh as the event it sends.
    await this.findSetupWorktrees();

    const observed: ObservedSession[] = [];
    const identities: IdentityChange[] = [];
    const checked: string[] = [];
    // Sessions of a terminal holder that is gone, and held sessions past the idle limit (PRD R94, R95).
    const lost: string[] = [];
    const idle: string[] = [];
    const idleSince: Record<string, number> = {};
    // A question reported while the reads ran makes their result stale for that session, which the next read decides (PRD R70). A held session
    // resumed, or being resumed, meanwhile is left to the next timed read and its markers (PRD R95). Checked once all providers' reads are done,
    // since the event applies them together.
    const marks = (session: Session | null) => session?.question?.id ?? '';
    const asked = new Map(sessions.map((session) => [session.id, marks(session)]));
    const endedBefore = new Set(sessions.filter((session) => session.state === 'ended').map((session) => session.id));

    // Read together, so no provider's read, such as Claude's with the limit it attaches to a turn end, waits for another's to start.
    const reads = await Promise.all(
      this.deps.providers
        .all()
        .map(([id]) => sessions.filter((session) => session.provider === id))
        .filter((own) => own.length > 0)
        .map(async (own) => ({ own, read: await this.observe(own[0]!.provider, own) })),
    );

    for (const { own, read } of reads) {
      if (read === null) {
        continue;
      }

      lost.push(...read.lost);
      idle.push(...read.idle);
      Object.assign(idleSince, read.idleSince);
      observed.push(...read.sessions);
      identities.push(...read.identities);
      checked.push(...own.filter((session) => !read.unobserved.includes(session.id)).map((session) => session.id));
    }

    const stale = new Set(sessions.filter((session) => marks(store.session(session.id)) !== asked.get(session.id)).map((session) => session.id));

    if (stale.size > 0) {
      this.again = true;
    }

    // A session that ended during the read, as by Stop, was read live before its end, so the read says nothing about it.
    for (const session of sessions) {
      if (!stillAsked(checks.get(session.id)!, store.session(session.id), session)) {
        stale.add(session.id);
      }
    }

    const fresh = checked.filter((id) => !stale.has(id));

    // Only a session already ended when the read began can be one a stopped server resumed; its provider holds it again (PRD R95).
    const revived = observed.filter((one) => !stale.has(one.sessionId) && endedBefore.has(one.sessionId)).flatMap((entry) => store.session(entry.sessionId) ?? []);

    // Not awaited, so no report, Stop or resume lands between the checks above and the sends below; a provider holds such a session again as asked.
    if (revived.length > 0) void this.deps.starts.reconcile(revived).catch((error: unknown) => this.deps.log(`holding sessions found running again failed: ${String(error)}`, 'warn'));

    if (fresh.length > 0) {
      const changed = identities.filter((change) => !stale.has(change.sessionId));

      this.deps.send({ type: 'roster', sessions: observed.filter((entry) => !stale.has(entry.sessionId)), checked: fresh, ...(changed.length > 0 ? { identities: changed } : {}) });
    }

    for (const sessionId of lost.filter((id) => !stale.has(id))) {
      this.deps.log(`session ${sessionId} ended: the terminal holder stopped`);
      this.deps.send({ type: 'session-ended', sessionId, cause: MESSAGES.holderStopped });
    }

    // The held sessions' list shows the idle time the limit measures (PRD R95); a stale read keeps the time read before.
    this.deps.held.idleRead(idleSince, stale);

    for (const sessionId of idle.filter((id) => !stale.has(id))) this.deps.send({ type: 'idle-release', sessionId });

    // A deferred release, as while a terminal is attached, is tried again once a read that is not stale finds the session idle past the limit;
    // one a stopped server left, at the first read (PRD R95).
    const due = this.releasesRead ? new Set(idle.filter((id) => !stale.has(id))) : null;
    this.releasesRead = true;
    for (const session of store.activeSessions()) {
      const target = session.releasing && !session.released && (due?.has(session.id) ?? true) && !lanes.pending(session.id, ENDS) ? this.deps.providers.get(session.provider)?.stopTarget(session) : null;
      if (target != null) this.deps.track(ENDING, () => this.deps.stop({ type: 'stop-session', ...target, reason: 'release' }));
    }
  }
}
