import type { Immediacy, LimitReading, ProviderRecord, Session, SessionMode, SessionState, Severity, PermissionMode, Provider } from '../model.js';
import type { Field } from '@volant/shared/settings/field';
import type { ConversationProvider } from './conversation.js';
import type { LogLevel, RepeatedWarnings } from './log.js';
import type { ModelChoice, ProviderDescriptor } from '@volant/shared/routes/newSessionRoutes';
import type { TerminalColorMap } from '@volant/shared/routes/sessionInputRoutes';
import type { ProviderSettings } from '@volant/shared/routes/settingsRoutes';
import type { FocusPage } from './source.js';
import type { CarriedEntry } from '../conversation/handoff.js';

/**
 * What a provider chooses for a new session before it starts: stored with the session and sent with its start, so a server restarted during the
 * start finds it. `providerRecord` is the provider's own record of how it runs the session, which only the provider reads.
 */
export interface SessionLaunch {
  nativeSessionId?: string;
  launchId?: string;
  providerRecord?: ProviderRecord;
}

/** What a provider's sessions are told about asking the operator and the conversation view. */
export interface ProviderInstructions {
  /** Whether its sessions are offered the question report, which they wait on once their turn ends. */
  questionReport: boolean;
  /** The report contract's closing paragraph: how to ask the operator. */
  ask: string;
  /** Its lines in the conversation rules: `view` after the state rule, `ask` after the question card rules. */
  rules: { view: string; ask: string };
}

/** A provider's own settings: the value of each field it declares (`ProviderSettings.fields`), by the field's key. */
export type ProviderValues = Readonly<Record<string, unknown>>;

/** How a session's terminal looks and is reached, which the page and the server use without running provider code. */
export interface TerminalDescriptor {
  lightColors: TerminalColorMap;
  /**
   * The terminal is the session's own process, which the terminal holder holds under its Volant Code session ID: the page's Resume
   * resumes it when it has ended, and its tooltips and History name `mode`, such as `Code Mode`, or no mode; absent when its terminal is its CLI's own.
   */
  session?: { mode: string | null };
}

/** What a waiting session waits on: a prompt before it starts, a permission prompt or the operator's answer. */
export type WaitKind = 'start-prompt' | 'permission' | 'question';

/**
 * A prompt the session waits on in its terminal, which the page reads from its screen and answers key by key, or the operator answers
 * in the terminal.
 */
export interface TerminalPrompt {
  shape: 'terminal-prompt';
  /** The page's card heading, such as "Claude asks for permission". */
  title: string;
  /** Who asks what, naming the session's mode, for the row's tooltip. */
  asks: string;
}

/**
 * What a session waits on the operator to answer, from its stored state; questions and approvals a provider asks through its own protocol come
 * from its conversation adapter (`ConversationAdapter.requests`).
 */
export type PendingInteraction = TerminalPrompt;

/** The modes a provider's sessions run in. */
export type ModeSupport =
  /** Both at once on every session: structured drives it and the terminal is a second client. */
  | { run: 'together' }
  /** Both, one at a time per session; the operator switches. Its `settings.launch.mode` holds new sessions' mode. */
  | { run: 'switch' }
  /** Only this one. */
  | { run: 'only'; mode: SessionMode };

/** A session's modes as its view states them: one shape per kind of support, so no field combination is left for readers to decode. */
export type SessionModes =
  | { run: 'together' }
  | { run: 'only'; mode: SessionMode }
  /** `switchRefusal`: why the session cannot switch now; null when it can. */
  | { run: 'switch'; mode: SessionMode; switchRefusal: string | null };

/**
 * What the server shows and offers for a session that only its provider knows, from the stored session alone: rows, the read model, the console,
 * the conversation view and History read it instead of the provider's own fields.
 */
export interface ProviderSessionView {
  /** Its short ID as the page shows it. */
  displayId: string | null;
  /** Its console terminal, as its provider draws and reaches it; absent without one. */
  console?: TerminalDescriptor;
  /** A message sent to it once it has ended resumes it first. */
  messageResumes: boolean;
  /** What it waits on while `waiting`; null in any other state. */
  waitsOn: WaitKind | null;
  /** What it waits on the operator to answer now. */
  pending: readonly PendingInteraction[];
  /**
   * Volant Code holds it: it types into it, stops it in every active state and continues it after a usage limit, so
   * every send to it goes through `HeldSessions.reserve`. It has nothing to do with the terminal holder: a Codex app-server session is held too.
   */
  held: boolean;
  /** Why the page never sends it a message, such as one Volant Code never held; null when it takes messages. */
  noMessages: string | null;
  /** Why the page has no console for it; null when it has one. */
  noConsole: string | null;
  /** The modes it runs in; its `run` always equals its provider's `modes.run`, and `sessionViewOf` treats a mismatch as no provider. */
  modes: SessionModes;
  /**
   * Who continues it after a usage limit when its CLI waits for the reset itself (`LimitReading.cli`), as the row and History say it; null
   * when its CLI never waits.
   */
  limitContinues: string | null;
}

/** What the server knows of a provider without running it: enough to check settings.json and draw its settings and sessions. */
export interface ProviderDeclaration extends Omit<ProviderDescriptor, 'id'> {
  settings: ProviderSettings;
  /** Whether a model name is one of its models, so triage in another provider uses that provider's default model instead. */
  ownsModel(model: string): boolean;
  /** A session of it as the server shows it; it reads the stored session only. */
  view(session: Session): ProviderSessionView;
  /** The modes its sessions run in, which the server checks against its members at startup (`checkModes`). */
  modes: ModeSupport;
  /** The variables of its sessions' shells that the report command sends to the server, by which it tells the copy that ran it; none when it tells none. */
  environment?: readonly string[];
  /** Its CLI's name, and the key of its setting that holds the CLI's path, whose folder starts the PATH its sessions get. */
  program: { name: string; setting: string };
}

/**
 * What a session's provider needs to stop it, which travels in the stop action because Delete removes the session's row before the stop runs.
 * Only the provider's own `stop` reads `data`.
 */
export interface StopTarget {
  sessionId: string;
  /** The registered provider's ID. */
  provider: string;
  shortId: string | null;
  /** The launch the stop was run under, which its writes to the session check again; set by the server. */
  launchId?: string | null;
  /** How the provider runs the session, in its own form; absent for its default. */
  data?: unknown;
}

/**
 * The terminal the web page's Console shows for a session, held in the terminal holder under its own ID, `id`: the session's own
 * process, which ends with the session and starts again only when it resumes, or a second client of the session, which ends without it. A client
 * starts when a console asks for it (`open`, which rejects with why not) and `close` ends it, if the holder holds it.
 */
export type SessionTerminal = { kind: 'session'; id: string } | { kind: 'client'; id: string; open(): Promise<void>; close(): Promise<void> };

/** What the server can do with one session through its provider; an operation the session cannot do is left out. */
export interface SessionOps {
  /** Resumes the ended session without a terminal: why not, or null. */
  resume?(): Promise<string | null>;
  /** A client outside Volant Code resumed the ended session, so Volant Code follows it. */
  resumedElsewhere?(): void;
  /** The terminal the Console shows for the session; none for a session the terminal holder never holds. */
  terminal?(): SessionTerminal;
  /**
   * Why a report from the caller whose variables `environment` holds is refused, such as one from a copy that is not the session's current one;
   * null to take it. Every caller may report for a session without it.
   */
  authorizeReport?(environment: Readonly<Record<string, string>>): string | null;
}

/** The instructions a session gets again from its session-start hook, and the session they are for. */
export interface Restored {
  session: Session;
  text: string;
}

/** An agent a session can run in. The server registers each by its ID; what knows the agent's CLI stays in its package. */
export interface ProviderKind extends ProviderDeclaration {
  /** The operations the session's provider can run on it now, from the stored session. */
  session(session: Session): SessionOps;
  /** Extra folders this session may read through local file links; paired devices never use them. None when absent. */
  localRoots?(session: Session): Promise<readonly string[]>;
  /**
   * What stops the session, read before Delete removes its row, so a session still starting is ended too; null when nothing of it runs
   * that Volant Code ends.
   */
  stopTarget(session: Session): StopTarget | null;
  /**
   * Stops or releases the session the action names, whose row Delete may have removed, and passes the result to
   * `settle`, which reports it to the flow. A release the provider puts off or skips, as while a terminal is attached, settles nothing.
   */
  stop(action: StopAction, settle: (failure: StopFailure | null) => Promise<void>): Promise<void>;
  /** Its own work on the server's minute timer, such as releasing sessions idle past the limit; absent with none. */
  wake?(): void;
  /**
   * Reads the given started sessions of its own, from the server's roster timer and for a session whose usage limit's next attempt is due; a
   * failed read leaves its sessions as they are. A turn end carries the limit it ended at.
   */
  observe(sessions: Session[]): Promise<Observations>;
  /** Stops the timers and watches it started and closes its connections, once no operation of the server uses them; never ends a session. */
  close(): void;
  /** Whether the server finds its CLI. */
  available(settings: ProviderValues): Promise<boolean>;
  /**
   * Its configured model, '' for its CLI's default, and the New session form's choices; `named` holds the other models settings.json
   * names that may be its own: the triage model and its task playbooks' models, without those another registered provider owns.
   */
  models(settings: ProviderValues, named: readonly string[]): Promise<{ configured: string; choices: ModelChoice[] }>;
  /** Triage in its CLI. */
  classify(input: ClassifyInput, settings: ProviderValues): Promise<ClassifyResult>;
  /** Its choices for a new session in `mode`, with `newUuid` for the IDs it picks; no side effect. */
  prepare(settings: ProviderValues, newUuid: () => string, mode: SessionMode): SessionLaunch;
  /**
   * Starts a session with what `prepare` chose and resolves once it runs. A start that may have run without confirmation resolves `pending` and never
   * an error, so it is not retried while it may run; the server fails a start that throws.
   */
  start(action: StartAction): Promise<StartResult>;
  /**
   * Settles its sessions a server that stopped left in flight, without sending a prompt again: a `starting` one, and an ended one a read
   * found running again under its stored launch, which it holds again before it first awaits, since the roster read that found it does not wait.
   * It answers for the starting ones only.
   */
  reconcile(sessions: Session[]): Promise<Reconciled[]>;
  /** Installs Volant Code's hooks for it, and has its CLI trust them where it must; the error to show, or null. */
  installHooks(): Promise<string | null>;
  /** Why an interactive session cannot start in it now, such as while Install hooks is off; null when it can. */
  interactiveRefusal(): string | null;
  /** Whether the server follows its sessions' turns now, without which their conversation is read-only, as Claude's while Install hooks is off. */
  followsTurns(): boolean;
  instructions: ProviderInstructions;
  /**
   * What its session-start hook gives `session`, the session of it the hook's native ID names, again after a compaction or a resume;
   * null for none.
   */
  restore(session: Session, source: 'compact' | 'resume'): Restored | null;
  /**
   * The user and assistant messages and the tool calls of a session of it, oldest first, as text, read from its CLI's own transcript, for
   * Continue on another provider…; none for a session that never started; why not when the transcript cannot be read.
   */
  exportConversation(session: Session): Promise<CarriedEntry[] | { error: string }>;
  /** The context window of its model `model`, in tokens, as its CLI gives it; null when it gives none. */
  contextWindow(model: string): Promise<number | null>;
}

export interface ClassifyInput {
  /** The triage playbook's body with the choices rendered in (core `triagePrompt`). */
  systemPrompt: string;
  choices: PlaybookChoice[];
  /** Whether the triage playbook rates immediacy and severity; without it, the schema has neither field. */
  rates: boolean;
  /** The anchor ids the context tags, such as `ticket`, `pr` and `c1`, one of which triage returns as the focus. */
  focusIds: string[];
  context: string;
  model: string | null;
  timeoutSeconds: number;
  /** A directory with no project instructions, such as the Volant Code folder. */
  cwd: string;
}

export type ClassifyResult = { playbook: string; immediacy: Immediacy | null; severity: Severity | null; focus: string | null } | { error: string };

export type LiveState = Exclude<SessionState, 'starting' | 'ended'>;

/** A Volant Code session on a successful read of its provider's sessions, with the state its provider's fast signal gives, or the read's. */
export interface ObservedSession {
  sessionId: string;
  state: LiveState;
  detail: string | null;
  /** A held session's process tree as the read found it, which the resume guard checks. */
  tree?: Array<{ pid: number; created: string }>;
  /** The usage or rate limit the turn the read found ended at. */
  limit?: LimitReading;
  /** The ended session runs again under this new launch, as when a client outside Volant Code resumed it. */
  launchId?: string;
}

/** A held process's session under a new native ID, as after `/clear`, `/branch` or `/resume` in its terminal, with its own state. */
export interface IdentityChange {
  sessionId: string;
  nativeSessionId: string;
  shortId: string;
  state: LiveState;
  detail: string | null;
}

/** What a provider tells the flow about its sessions (`ProviderPorts.send`). */
export type ProviderEvent =
  /** A live session's state from its provider's fast signal; `limit`: what the provider read about the limit a turn ended at. */
  | { type: 'state-observed'; sessionId: string; state: LiveState; detail: string | null; limit?: LimitReading | null }
  /** A limit read after the turn end's state, such as one its CLI writes just after the turn ends. */
  | { type: 'limit-found'; sessionId: string; limit: LimitReading }
  /** The process the server held for the session is gone, with why, such as its terminal holder stopping. */
  | { type: 'session-ended'; sessionId: string; cause: string }
  /** The held session has been idle past its provider's idle limit, so the server ends it. */
  | { type: 'idle-release'; sessionId: string }
  /**
   * A resume of this ended session is about to start under this launch, stored first so a server restart during the spawn can recognize it.
   */
  | { type: 'resuming'; sessionId: string; launchId: string }
  /** The ended session runs again under this launch, resumed by the server or found live under its stored launch. */
  | { type: 'resumed'; sessionId: string; launchId: string };

/** A session's start as its provider runs it, with the provider's choices for it (`prepare`). */
export type StartAction = {
  sessionId: string;
  workItemId: number;
  /** The provider that starts it. */
  provider: Provider;
  cwd: string;
  /** The first message. */
  prompt: string;
  /** The report contract, appended to the system prompt. */
  contract: string;
  name: string;
  permissionMode: PermissionMode;
  model: string | null;
  /** The mode it starts in: one of its provider's modes, and for `together`, `structured`, which drives it. */
  mode: SessionMode;
} & SessionLaunch;

export type StopReason = 'operator' | 'release';

/**
 * A session's stop or release. The stop target travels with it, because Delete removes the session's row before its stop runs. `leftovers`: ends
 * the processes of an ended Code Mode session's last process tree that still run. `now`: a release whose end does not wait for the idle limit,
 * as for a setup session whose usage-limit wait timed out; an attached terminal or recent input still defers it.
 */
export type StopAction = { reason: StopReason; leftovers?: true; now?: true } & StopTarget;
export interface StopFailure { error: string; cancelled?: true }

/**
 * `startPrompt`: the session runs but waits on a prompt before it starts, which the operator answers on the page or in its Console tab; its value
 * is the state detail the session waits with, which its provider's view reads.
 */
/** `launchId`: the launch of a Code Mode session's process. */
export type StartResult = { shortId: string; nativeSessionId: string; startPrompt?: string; launchId?: string; pending?: string } | { error: string };

/** The session a runner's stop acts on; a deleted session's row is gone, so the provider passes what the runner needs. */
export interface SessionTarget {
  sessionId: string;
  shortId: string | null;
  /** The launch the target was read under: the end's writes to the session are checked against it, so a late one never ends a later launch. */
  launchId?: string | null;
  /** The Code Mode runner only: ends these processes of the ended session's last tree that still run, instead of the session. */
  lastTree?: Array<{ pid: number; created: string }>;
}

/**
 * What a session's hook marker, or the provider's other fast signals, say without starting a process: when it was last written, and the live
 * state it gives, or null when it sets none.
 */
export interface MarkerReading {
  at: number;
  observed: { state: LiveState; detail: string | null } | null;
  /** A held session's compaction, which says nothing about whether a turn runs: a manual `/compact` ends with no Stop. */
  compacted?: true;
}

/** What a restarted server learns about a session it left starting; `pending` says why it cannot tell yet, and the server asks again at its next roster read. */
export type Reconciled =
  | { sessionId: string; started: { shortId: string; nativeSessionId: string; startPrompt?: string } }
  | { sessionId: string; failed: string }
  | { sessionId: string; pending: string; attention?: true; clearable?: true };

/** Starts, observes and stops the sessions of one agent provider. */
export interface SessionRunner {
  /**
   * Starts a session and resolves once it runs. A start that may have run without confirmation, such as one whose request's answer was lost,
   * resolves `pending` and never an error, so it is not retried while it may run; the server fails a start that throws.
   */
  start(action: StartAction): Promise<StartResult>;
  /**
   * Liveness and state of the given started sessions; a session left out has ended. `identities` holds held processes' new IDs, which replace
   * their sessions'. `unobserved` names sessions the read found but could not tell the state of; they stay as they are. A failed read changes nothing.
   */
  observe(sessions: Session[]): Promise<{ sessions: ObservedSession[]; identities?: IdentityChange[]; gone?: true; idle?: string[]; idleSince?: Record<string, number>; unobserved?: string[] } | { error: string }>;
  /** Fast readings of the given started sessions by native session ID, read without starting a process. */
  markers(sessions: Session[]): Map<string, MarkerReading>;
  /**
   * The Code Mode runner only: the terminals attached to a held session and its last input, which defer its end. Its observation adds `gone` when
   * the terminal holder is gone, so its sessions end through `session-ended`, `idle` for held sessions past the idle limit, and `idleSince`, when each live held session's idle time started.
   */
  heldActivity?(sessionId: string): Promise<{ clients: number; lastInputAt: number | null; lastOutputAt?: number | null } | { error: string }>;
  /**
   * The Code Mode runner only: resumes an ended session in the holder under a new launch. `unconfirmed` says why the holder did not
   * confirm the spawn, which may have run.
   */
  resumeHeld?(
    session: Pick<Session, 'id' | 'provider' | 'nativeSessionId' | 'cwd' | 'workItemId' | 'providerRecord'>,
    permissionMode: PermissionMode,
    label: string,
    launchId?: string,
    fresh?: { contract: string; name: string; model: string | null },
  ): Promise<{ launchId: string; unconfirmed?: string } | { error: string }>;
  /** The Code Mode runner only: a new launch ID for a resume, which the server stores before the spawn. */
  newLaunchId?(): string;
  /** The Code Mode runner only: the members of a process tree that still run, matched by pid and creation time. */
  leftovers?(tree: Array<{ pid: number; created: string }>): Promise<Array<{ pid: number; created: string }> | { error: string }>;
  stop(target: SessionTarget, reason: StopReason): Promise<StopFailure | null>;
  /** Settles the sessions a server that stopped left `starting`, after a restart. */
  reconcile(sessions: Session[]): Promise<Reconciled[]>;
  /** Installs Volant Code's hooks for the provider, and has the provider trust them when it must; returns the error to show, or null. */
  installHooks(): Promise<string | null>;
}

/** What one read of a provider's started sessions found; a session the read looked at and lists nowhere has ended. */
export interface Observations {
  sessions: ObservedSession[];
  /** Held processes' new native IDs, which replace their sessions'. */
  identities: IdentityChange[];
  /** Sessions whose terminal holder is gone, which end with that cause rather than through the read. */
  lost: string[];
  /** Held sessions past the idle limit, and when each live held session's idle time started. */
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

export interface ExecResult {
  code: number | null;
  stdout: string;
  stderr: string;
  /** The executable was not found. */
  missing: boolean;
  timedOut: boolean;
}

export interface ExecOptions {
  cwd?: string;
  stdin?: string;
  timeoutMs: number;
  /** Variables added to the CLI environment. */
  env?: Record<string, string>;
}

/** Runs a CLI without a shell, so a prompt's leading slash command reaches it unchanged. */
export type Exec = (file: string, args: string[], options: ExecOptions) => Promise<ExecResult>;

/** Reads the name a provider's CLI gives its sessions, from the files the CLI keeps; null while it has named a session nothing. */
export interface TitleReader {
  title(session: Pick<Session, 'nativeSessionId' | 'retiredIds' | 'cwd'>): string | null;
}

/** What a resume of a session starts with from its work item, as its start had them. */
export interface ResumeLaunch {
  permissionMode: PermissionMode;
  /** The model a promptless session's fresh start takes: the work item's, or the default one. A resume passes none, so the CLI keeps the session's. */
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

/** The server's lane per session, which orders every operation the server issues on it. */
export interface SessionLanesPort {
  /**
   * Runs a resume of the session once the operations admitted before it end. Past its deadline the call answers with `late(deadline)`, and with
   * `stopped()` when a Stop of the session, asked for while the resume waits or runs, ends it; `work` applies its own result only while `current()`.
   */
  resume<T>(sessionId: string, work: (operation: SessionOperation) => Promise<T>, late: (deadlineMs: number) => T, stopped: () => T): Promise<T>;
  /** Runs a start of a second terminal of the session, such as a console's, in its lane, as `resume` runs a resume. */
  terminal<T>(sessionId: string, work: (operation: SessionOperation) => Promise<T>, late: (deadlineMs: number) => T, stopped: () => T): Promise<T>;
  /** Whether a stop or release of the session runs or waits. */
  ending(sessionId: string): boolean;
  /** Whether a resume of the session runs or waits in its lane. */
  resuming(sessionId: string): boolean;
  /** Whether a resume of the session runs now, or one a Stop took the lane from still runs and ends what it started itself. */
  resumeInFlight(sessionId: string): boolean;
}

/**
 * What the server gives a provider when it registers it, the same for every provider: the settings, the store's
 * sessions, the terminal holder, the session lanes and the flow, each as the narrow call its parts use. `Holder` is what a lookup of the terminal
 * holder answers, the holder package's `HolderLookup`, a parameter so this package needs none of the holder's types.
 */
export interface ProviderPorts<Holder> {
  /** The operator's home folder, where a CLI keeps its own files unless `env` moves them. */
  osHome: string;
  /** The server's environment variables, such as one that moves a CLI's own folder. */
  env: Readonly<Record<string, string | undefined>>;
  volantFolder: string;
  exec: Exec;
  /** The provider's own settings, as settings.json holds them now. */
  values(): ProviderValues;
  /** The Node.js the hooks run (`sessions.nodePath`). */
  nodePath(): string;
  /** Whether Install hooks is on. */
  hooks(): boolean;
  /** Whether the server has finished its startup and not begun to stop; a provider's timers and watches act only then. */
  running(): boolean;
  /** How long a session the server keeps may stay idle before it is released; a start flag can set a shorter limit for tests and live acceptance. */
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
    /** Whether the session is its work item's latest and the work item is not done, so a client outside Volant Code may continue it. */
    revivable(session: Session): boolean;
    /** Stores the native IDs a running session gave and the provider's own record of it; nothing for a deleted session. */
    update(id: string, fields: Partial<Pick<Session, 'nativeSessionId' | 'shortId' | 'providerRecord'>>): void;
  };
  /** The work item's key, `<source> <source key>`, which the holder lists with a terminal; null for a work item that is gone. */
  workItemKey(workItemId: number): string | null;
  /** What a resume of the session starts with; null when no work item holds it. */
  resumeLaunch(session: Session): ResumeLaunch | null;
  /** The session's report contract and its conversation rules. */
  contract(session: Session): string;
  rules(session: Session): string;
  /** The running holder; with `start`, one is started when none runs. */
  holder(start: boolean): Promise<Holder>;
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
  /** Records the leftover pids a resume was refused for, or clears them with null. */
  guard(sessionId: string, pids: number[] | null): void;
  /** Reads every session's state again. */
  readRoster(): Promise<void>;
  /** Applies an event to the flow. */
  send(event: ProviderEvent): void;
  /** Runs `work` as an operation the server's restart waits for, named by `reason`. */
  run<T>(reason: string, work: () => Promise<T>): Promise<T>;
  /** Runs `work` as such an operation that no caller waits for; its failure is logged. */
  track(reason: string, work: () => Promise<void>): void;
  /** Warns once of a read that keeps failing, and says when it works again. */
  repeated: RepeatedWarnings;
  now(): number;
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

/** The registered providers' declarations, by ID, in registration order; the first is the default `sessions.provider`. */
export type ProviderDeclarations = readonly (readonly [string, ProviderDeclaration])[];

/** The providers the composition root registers, by ID, in registration order. */
export type ProviderContributions<Holder> = readonly (readonly [string, ProviderContribution<Holder>])[];

export interface PlaybookChoice {
  name: string;
  description: string;
  /** The page the playbook's work is done on, named beside it so triage chooses a comment there. */
  focus: FocusPage | null;
}
