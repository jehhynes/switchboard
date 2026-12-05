import type { Exec, FlowEvent, LogLevel, PermissionMode, ProviderDeclaration, ProviderDeclarations, ProviderKind, ProviderValues, RepeatedLog, Session } from '@switchboard/core';
import type { ConversationProvider } from './adapter.js';
import type { TitleReader } from './fileTail.js';

/** What a resume of a session starts with from its work item, as its start had them. */
export interface ResumeLaunch {
  permissionMode: PermissionMode;
  /** The work item's model, or the default one. */
  model: string | null;
  /** The holder's label for the session. */
  label: string;
  /** The session's report contract. */
  contract: string;
  /** The session's name, which a promptless session's fresh start takes; empty for an interactive work item. */
  name: string;
}

/** An operation running in its session's lane. */
export interface SessionOperation {
  /** Whether its result still applies: it has not passed its deadline, or no later operation of the session has started since. */
  current(): boolean;
}

/**
 * The server's lane per session, which orders its start, resume, stop and release (target-architecture.md § 8.3), and what defers a held
 * session's release: an attach about to connect, or a message being typed.
 */
export interface SessionLanesPort {
  /**
   * Runs a resume of the session once the operations admitted before it end. Past its deadline the call answers with `late(deadline)`, and with
   * `stopped()` when a Stop of the session takes the lane from it; `work` applies its own result only while `current()`.
   */
  resume<T>(sessionId: string, work: (operation: SessionOperation) => Promise<T>, late: (deadlineMs: number) => T, stopped: () => T): Promise<T>;
  /** Whether a stop or release of the session runs or waits. */
  ending(sessionId: string): boolean;
  /** Resolves once no stop or release of the session runs or waits. */
  afterEnd(sessionId: string): Promise<void>;
  /** Whether a resume of the session runs now. */
  resuming(sessionId: string): boolean;
  /** Whether a resume of the session runs now, or one a Stop took the lane from still runs and ends what it started itself. */
  resumeInFlight(sessionId: string): boolean;
  reserve(sessionId: string, ms: number): void;
  unreserve(sessionId: string): void;
  reserved(sessionId: string): boolean;
  isTyping(sessionId: string): boolean;
}

/**
 * What the server gives a provider when it registers it (target-architecture.md § 8.1), the same for every provider: the settings, the store's
 * sessions, the terminal holder, the session lanes and the flow, each as the narrow call its parts use. `Holder` is what a lookup of the terminal
 * holder answers, the holder package's `HolderLookup`, a parameter so this package needs none of the holder's types.
 */
export interface ProviderPorts<Holder> {
  /** The operator's home folder, where a CLI keeps its own files unless `env` moves them. */
  osHome: string;
  /** The server's environment variables, such as one that moves a CLI's own folder. */
  env: Readonly<Record<string, string | undefined>>;
  switchboardFolder: string;
  exec: Exec;
  /** The provider's own settings, as settings.json holds them now. */
  values(): ProviderValues;
  /** The Node.js the hooks run (`sessions.nodePath`). */
  nodePath(): string;
  /** Whether Install hooks is on. */
  hooks(): boolean;
  /** The other registered providers, so a provider can tell a model another one owns. */
  others(): ProviderDeclarations;
  /** Whether the server has finished its startup and not begun to stop; a provider's timers and watches act only then. */
  running(): boolean;
  /** The idle limit after which a session the server keeps is released (`--code-mode-idle-ms`). */
  idleMs: number;
  sessions: {
    session(id: string): Session | null;
    /** The started sessions, and those of them that have not ended, of every provider. */
    started(): Session[];
    active(): Session[];
    /** The latest session of this provider with the native ID. */
    byNativeId(nativeSessionId: string): Session | null;
    /** The native session IDs of every session the store holds, retired ones included. */
    nativeIds(): Set<string>;
    /** Whether the session is its work item's latest, which alone continues the work. */
    latest(session: Session): boolean;
    /** Whether the session is its work item's latest and the work item is not done, so a client outside Switchboard may continue it. */
    revivable(session: Session): boolean;
    /** Stores the native IDs a running session gave and the provider's own record of it; nothing for a deleted session. */
    update(id: string, fields: Partial<Pick<Session, 'nativeSessionId' | 'shortId' | 'providerRecord'>>): void;
  };
  /** The work item's key, `<source> <source key>`, which the holder lists with a terminal; null for a work item that is gone. */
  workItemKey(workItemId: number): string | null;
  /** The holder's label for a session's terminal: its name and its native ID. */
  label(session: Session): string;
  /** What a resume of the session starts with; null when no work item holds it. */
  resumeLaunch(session: Session): ResumeLaunch | null;
  /** The session's report contract and its conversation rules. */
  contract(session: Session): string;
  rules(session: Session): string;
  /** The running holder; with `start`, one is started when none runs. */
  holder(start: boolean): Promise<Holder>;
  /** The port and token of the connected holder, which the attach client connects to; null while none answered. */
  holderRecord(): { port: number; token: string } | null;
  /** Calls `listener` when no terminal holder holds the lock any more, as a lookup before a start finds. */
  onHolderGone(listener: () => void): void;
  /** The holder's terminals as the server last listed them. */
  terminals: {
    /** The session's screen, with when a terminal attached to it last typed a key; null when the holder cannot tell. */
    screen(sessionId: string): Promise<{ keyAt: number | null } | null>;
    /** When a key was last typed in the session's live terminal; undefined while the holder lists none. */
    typedAt(sessionId: string): number | null | undefined;
    /** Lists the holder's terminals again. */
    read(): Promise<void>;
  };
  lanes: SessionLanesPort;
  /** Records the leftover pids a resume was refused for, or clears them with null (PRD R95). */
  guard(sessionId: string, pids: number[] | null): void;
  /** Reads every session's state again. */
  readRoster(): Promise<void>;
  /** Applies an event to the flow. */
  send(event: FlowEvent): void;
  /** Runs `work` as an operation the server's restart waits for, named by `reason`. */
  run<T>(reason: string, work: () => Promise<T>): Promise<T>;
  /** Runs `work` as such an operation that no caller waits for; its failure is logged. */
  track(reason: string, work: () => Promise<void>): void;
  /** Warns once of a read that keeps failing, and says when it works again. */
  repeated: Pick<RepeatedLog, 'warn' | 'recovered'>;
  now(): number;
  sleep(ms: number): Promise<void>;
  log(line: string, level?: LogLevel): void;
}

/** A registered provider as it runs: its operations, its conversation adapter, and the reader of the titles its CLI gives sessions. */
export interface ProviderRuntime extends Omit<ProviderKind, keyof ProviderDeclaration>, ConversationProvider {
  titles: TitleReader;
}

/** A provider as the composition root registers it: its declaration, and what builds it from the server's ports. */
export interface ProviderContribution<Holder> extends ProviderDeclaration {
  create(ports: ProviderPorts<Holder>): ProviderRuntime;
}

/** The providers the composition root registers, by ID, in registration order. */
export type ProviderContributions<Holder> = readonly (readonly [string, ProviderContribution<Holder>])[];
