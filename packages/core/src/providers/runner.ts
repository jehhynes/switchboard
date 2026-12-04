import type { FlowAction, StopReason } from '../transitions/flow.js';
import type { IdentityChange, LiveState, ObservedSession } from '../transitions/observation.js';
import type { Session } from '../model.js';
import type { PermissionMode } from '../settings/settings.js';
import type { RepeatedLog } from '../log.js';

/** `newer` and `older`: a fork of the session's family created after or before its current copy, or a retired copy (PRD R78). */
export type CopyRelation = 'newer' | 'older' | 'unrelated';

export type StartAction = Extract<FlowAction, { type: 'start-session' }>;
export type StopAction = Extract<FlowAction, { type: 'stop-session' }>;
export interface StopFailure { error: string; cancelled?: true }

/**
 * `startPrompt`: the session runs but waits on a prompt before it starts, which the operator answers through Open in terminal (PRD R41); its value
 * is the state detail the session waits with, which its provider's view reads.
 */
/** `launchId`: the launch of a Code Mode session's process (PRD R93). */
export type StartResult = { shortId: string; nativeSessionId: string; startPrompt?: string; launchId?: string; pending?: string } | { error: string };

/** The session a runner's stop acts on; a deleted session's row is gone, so the provider passes what the runner needs. */
export interface SessionTarget {
  sessionId: string;
  shortId: string | null;
  /** The Code Mode runner only: ends these processes of the ended session's last tree that still run, instead of the session (PRD R95). */
  lastTree?: Array<{ pid: number; created: string }>;
}

/**
 * What a session's hook marker, or the provider's other fast signals, say without starting a process: when it was last written,
 * the live state it gives, or null when it sets none, and whether only a roster read can decide the session, as when its process
 * may have ended or moved to an interactive process.
 */
export interface MarkerReading {
  at: number;
  /** The session's working directory, when the marker records it. */
  cwd?: string | null;
  observed: { state: LiveState; detail: string | null } | null;
  recheck: boolean;
  /** A held session's compaction, which says nothing about whether a turn runs: a manual `/compact` ends with no Stop (mechanics M65). */
  compacted?: true;
}

/** What a restarted server learns about a session it left starting; `pending` says why it cannot tell yet, and the server asks again at its next roster read. */
export type Reconciled =
  | { sessionId: string; started: { shortId: string; nativeSessionId: string; startPrompt?: string } }
  | { sessionId: string; failed: string }
  | { sessionId: string; pending: string; attention?: true; clearable?: true };

/** Starts, observes and stops the sessions of one agent provider (architecture.md § Components). */
export interface SessionRunner {
  /**
   * Starts a session and resolves once it runs. A start that may have run without confirmation, such as one whose request's answer was lost,
   * resolves `pending` and never an error, so it is not retried while it may run; the server fails a start that throws.
   */
  start(action: StartAction): Promise<StartResult>;
  /**
   * Liveness and state of the given started sessions; a session left out has ended. `forks` holds live forks that may replace a session
   * (PRD R78). `unobserved` names sessions the read found but could not tell the state of; they stay as they are. A failed read changes nothing.
   */
  observe(sessions: Session[]): Promise<{ sessions: ObservedSession[]; forks?: IdentityChange[]; gone?: true; idle?: string[]; idleSince?: Record<string, number>; unobserved?: string[] } | { error: string }>;
  /** How a native session relates to the session's current copy; a provider without forks leaves it out (PRD R78). */
  relation?(nativeSessionId: string, session: Session): CopyRelation;
  /** The session of which the native session is a newer fork, among the given sessions, or null. */
  forkOf?(nativeSessionId: string, sessions: Session[]): Session | null;
  /** The live session with this native ID, which the operator started outside Switchboard, or null; a provider that cannot register leaves it out (PRD R81). */
  live?(nativeSessionId: string): Promise<{ shortId: string; cwd: string } | null | { error: string }>;
  /** The Code Mode runner only: the given session whose held process, or a nested run of it, wrote the native session's marker, or null (PRD R81). */
  heldBy?(nativeSessionId: string, sessions: Session[]): Session | null;
  /** Fast readings of the given started sessions by native session ID, read without starting a process. */
  markers(sessions: Session[]): Map<string, MarkerReading>;
  /**
   * The Code Mode runner only: the terminals attached to a held session and its last input, which defer its end (PRD R95). Its observation adds `gone` when
   * the terminal holder is gone, so its sessions end through `session-ended` (PRD R94), `idle` for held sessions past the idle limit, and `idleSince`, when each live held session's idle time started.
   */
  heldActivity?(sessionId: string): Promise<{ clients: number; lastInputAt: number | null; lastOutputAt?: number | null } | { error: string }>;
  /**
   * The Code Mode runner only: resumes an ended session in the holder under a new launch (PRD R95); `contract` goes in a registered session's
   * appended prompt, which its start never had (PRD R81). `unconfirmed` says why the holder did not confirm the spawn, which may have run.
   */
  resumeHeld?(
    session: Pick<Session, 'id' | 'nativeSessionId' | 'cwd' | 'workItemId' | 'withoutCodeMode'>,
    permissionMode: PermissionMode,
    model: string | null,
    label: string,
    launchId?: string,
    fresh?: { contract: string; name: string },
    contract?: string,
  ): Promise<{ launchId: string; unconfirmed?: string } | { error: string }>;
  /** The Code Mode runner only: a new launch ID for a resume, which the server stores before the spawn (PRD R95). */
  newLaunchId?(): string;
  /** The Code Mode runner only: the members of a process tree that still run, matched by pid and creation time (PRD R95). */
  leftovers?(tree: Array<{ pid: number; created: string }>): Promise<Array<{ pid: number; created: string }> | { error: string }>;
  stop(target: SessionTarget, reason: StopReason): Promise<StopFailure | null>;
  /** Settles the sessions a server that stopped left `starting`, after a restart (PRD R43). */
  reconcile(sessions: Session[]): Promise<Reconciled[]>;
  /** Installs Switchboard's hooks for the provider, and has the provider trust them when it must; returns the error to show, or null. */
  installHooks(): Promise<string | null>;
}

/** What one read of a provider's started sessions found; a session the read looked at and lists nowhere has ended. */
export interface Observations {
  sessions: ObservedSession[];
  /** Live copies under new native IDs that may replace a session (PRD R78). */
  forks: IdentityChange[];
  /** Sessions whose terminal holder is gone, which end with that cause rather than through the read (PRD R94). */
  lost: string[];
  /** Held sessions past the idle limit, and when each live held session's idle time started (PRD R95). */
  idle: string[];
  idleSince: Record<string, number>;
  /** Sessions the read could not decide, as when it failed; they stay as they are. */
  unobserved: string[];
  /**
   * When the operator last typed in the own terminal of each listed session that waits on its usage limit, which the server's own typing never
   * sets: null for never. Absent when the provider's sessions have no terminal of their own; a session whose terminal could not be read is left out.
   */
  typedAt?: Record<string, number | null>;
}

/**
 * A provider's observation from its runners' reads, each over its own sessions, named as the server log names them. A failed read leaves its
 * sessions as they are and is warned of once until it succeeds again; a read that finds the terminal holder gone ends its live sessions.
 */
export async function observeRunners(reads: ReadonlyArray<{ name: string; runner: Pick<SessionRunner, 'observe'>; sessions: Session[] }>, repeated: Pick<RepeatedLog, 'warn' | 'recovered'>): Promise<Observations> {
  const all: Observations = { sessions: [], forks: [], lost: [], idle: [], idleSince: {}, unobserved: [] };

  for (const { name, runner, sessions } of reads) {
    if (sessions.length === 0) {
      continue;
    }

    const read = await runner.observe(sessions);

    if ('error' in read) {
      repeated.warn(`roster-${name}`, `sessions: could not list running ${name} sessions: ${read.error.replace(/\.$/, '')}; trying again`);
      all.unobserved.push(...sessions.map((session) => session.id));
      continue;
    }

    repeated.recovered(`roster-${name}`, `sessions: ${name} sessions can be listed again`);

    // Interrupted work ends with the cause, not through the read's end path (PRD R94).
    if (read.gone === true) {
      all.lost.push(...sessions.filter((session) => session.state !== 'ended').map((session) => session.id));
      all.unobserved.push(...sessions.map((session) => session.id));
      continue;
    }

    all.sessions.push(...read.sessions);
    all.forks.push(...(read.forks ?? []));
    all.idle.push(...(read.idle ?? []));
    Object.assign(all.idleSince, read.idleSince ?? {});
    all.unobserved.push(...(read.unobserved ?? []));
  }

  return all;
}
