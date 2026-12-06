import type { ClassifyInput, ClassifyResult } from './classifier.js';
import type { Field } from '../settings/field.js';
import type { ProviderRecord, Session } from '../model.js';
import type { SessionSettings } from '../settings/settings.js';
import type { Observations, Reconciled, StartAction, StartResult, StopAction, StopFailure } from './runner.js';

/** A provider's mark is SVG path data in a 24 by 24 box. Without theme colours it takes the text colour. */
export interface ProviderDescriptor {
  id: string;
  label: string;
  icon: string;
  color?: { light: string; dark: string };
}

export function providerDescriptor([id, { label, icon, color }]: readonly [string, ProviderDeclaration]): ProviderDescriptor {
  return { id, label, icon, ...(color && { color }) };
}

/** A model the New session form's Model list offers: what is sent, and what it shows. */
export interface ModelChoice {
  id: string;
  label: string;
}

/**
 * What a provider chooses for a new session before it starts: stored with the session and sent with its start, so a server restarted during the
 * start finds it (PRD R93). `providerRecord` is the provider's own record of how it runs the session, which only the provider reads.
 */
export interface SessionLaunch {
  nativeSessionId?: string;
  launchId?: string;
  providerRecord?: ProviderRecord;
}

/** What a provider's sessions are told about asking the operator and the conversation view (PRD R23, R70, R103). */
export interface ProviderInstructions {
  /** Whether its sessions are offered the question report, which they wait on once their turn ends (PRD R70). */
  questionReport: boolean;
  /** The report contract's closing paragraph: how to ask the operator. */
  ask: string;
  /** Its lines in the conversation rules: `view` after the state rule, `ask` after the question card rules. */
  rules: { view: string; ask: string };
}

/** What a provider adds to settings.json: its settings, and those of them a session of it starts with. */
export interface ProviderSettings {
  /** Its settings in settings.json's `sessions` object, keyed from there, checked by their type when the file loads (PRD R22, R54). */
  fields: readonly Field[];
  /** The permission modes its sessions can run in, which a playbook run in it may name. */
  permissionModes: readonly string[];
  /** The keys of its fields that hold a new session's permission mode and model, which a task playbook's own override (PRD R22). */
  launch: { permissionMode: string; model: string };
}

/** A provider's own settings: the value of each field it declares (`ProviderSettings.fields`), by the field's key. */
export type ProviderValues = Readonly<Record<string, unknown>>;

/** The values of `provider`'s fields in settings.json's `sessions` object, where a key with a dot names a nested object's key. */
export function providerValues(sessions: SessionSettings, provider: ProviderSettings): ProviderValues {
  return Object.fromEntries(
    provider.fields.map((field) => {
      const dot = field.key.indexOf('.');
      const value = dot === -1 ? sessions[field.key] : (sessions[field.key.slice(0, dot)] as Readonly<Record<string, unknown>> | undefined)?.[field.key.slice(dot + 1)];

      return [field.key, value];
    }),
  );
}

/** The provider's dark-to-light terminal colour mapping, as hex RGB strings. */
export interface TerminalColorMap {
  text: Readonly<Record<string, string>>;
  background: Readonly<Record<string, string>>;
}

/** How a session's terminal looks and is reached, which the page and the server use without running provider code. */
export interface TerminalDescriptor {
  lightColors: TerminalColorMap;
  /**
   * The terminal is the session's own process, which the terminal holder holds under its Switchboard session ID (PRD R95): the page's Resume
   * resumes it when it has ended, and its tooltips and History name `mode`, such as `Code Mode`, or no mode; absent when its terminal is its CLI's own.
   */
  session?: { mode: string | null };
}

/** What a waiting session waits on: a prompt before it starts (PRD R41), a permission prompt or the operator's answer (PRD R70). */
export type WaitKind = 'start-prompt' | 'permission' | 'question';

/**
 * A prompt the session waits on in its terminal (PRD R41, R70), which the page reads from its screen and answers key by key, or the operator answers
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

/**
 * What the server shows and offers for a session that only its provider knows, from the stored session alone: rows, the read model, the console,
 * the conversation view and History read it instead of the provider's own fields.
 */
export interface ProviderSessionView {
  /** Its short ID as the page shows it. */
  displayId: string | null;
  /** Its console terminal, as its provider draws and reaches it; absent without one. */
  console?: TerminalDescriptor;
  /** A message sent to it once it has ended resumes it first (PRD R107). */
  messageResumes: boolean;
  /** What it waits on while `waiting`; null in any other state. */
  waitsOn: WaitKind | null;
  /** What it waits on the operator to answer now. */
  pending: readonly PendingInteraction[];
  /** Switchboard holds it: it types into it, stops it in every active state and continues it after a usage limit (PRD R95, R107, R111). */
  held: boolean;
  /** Why the page never sends it a message, such as one Switchboard never held; null when it takes messages. */
  noMessages: string | null;
  /** Why the page has no console for it; null when it has one. */
  noConsole: string | null;
}

/** What the server knows of a provider without running it: enough to check settings.json and draw its settings and sessions. */
export interface ProviderDeclaration extends Omit<ProviderDescriptor, 'id'> {
  settings: ProviderSettings;
  /** Whether a model name is one of its models, so triage in another provider uses that provider's default model instead (PRD R18). */
  ownsModel(model: string): boolean;
  /** A session of it as the server shows it; it reads the stored session only. */
  view(session: Session): ProviderSessionView;
  /**
   * Who continues a session of it whose CLI waits for a usage limit's reset itself (`LimitReading.cli`), as the row and History say it; null when
   * its CLI never waits.
   */
  limitContinues: string | null;
  /** The variables of its sessions' shells that the report command sends to the server, by which it tells the copy that ran it; none when it tells none. */
  environment?: readonly string[];
  /** Its CLI's name, and the key of its setting that holds the CLI's path, whose folder starts the PATH its sessions get. */
  program: { name: string; setting: string };
}

/** The registered providers' declarations, by ID, in registration order; the first is the default `sessions.provider`. */
export type ProviderDeclarations = readonly (readonly [string, ProviderDeclaration])[];

/** `session` as its provider shows it; a session of a provider that is not registered is shown with nothing the server can do with it. */
export function sessionViewOf(providers: ProviderDeclarations, session: Session): ProviderSessionView {
  const provider = providers.find(([id]) => id === session.provider)?.[1];

  if (provider !== undefined) {
    return provider.view(session);
  }

  const unknown = `Switchboard has no provider ${session.provider}, so this session takes no messages here.`;

  return { displayId: session.shortId, messageResumes: false, waitsOn: session.state === 'waiting' ? 'question' : null, pending: [], held: false, noMessages: unknown, noConsole: `Switchboard has no provider ${session.provider}, so this session has no console here.` };
}

/** Why a message or resume cannot reach a session (architecture.md § Typing a message). */
export const SESSION_ENDED = 'The session has ended.';
/** Why an ended session cannot resume: only its work item's latest session continues the work. */
export const NOT_LATEST = 'A newer session of this work item started; this one cannot resume.';

/**
 * What a session's provider needs to stop it, which travels in the stop action because Delete removes the session's row before the stop runs
 * (target-architecture.md § 4.4). Only the provider's own `stop` reads `data`.
 */
export interface StopTarget {
  sessionId: string;
  /** The registered provider's ID. */
  provider: string;
  shortId: string | null;
  /** The launch the stop was run under, which its writes to the session check again (target-architecture.md § 8.3); set by the server. */
  launchId?: string | null;
  /** How the provider runs the session, in its own form; absent for its default. */
  data?: unknown;
}

/**
 * The terminal the web page's Console shows for a session, held in the terminal holder under its own ID, `id` (PRD R95, R107): the session's own
 * process, which ends with the session and starts again only when it resumes, or a second client of the session, which ends without it. A client
 * starts when a console asks for it (`open`, which rejects with why not) and `close` ends it, if the holder holds it.
 */
export type SessionTerminal = { kind: 'session'; id: string } | { kind: 'client'; id: string; open(): Promise<void>; close(): Promise<void> };

/** What the server can do with one session through its provider; an operation the session cannot do is left out. */
export interface SessionOps {
  /** Resumes the ended session without a terminal (PRD R95, R107): why not, or null. */
  resume?(): Promise<string | null>;
  /** A client outside Switchboard resumed the ended session, so Switchboard follows it (PRD R107). */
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

/** An agent a session can run in (PRD R22). The server registers each by its ID; what knows the agent's CLI stays in its package. */
export interface ProviderKind extends ProviderDeclaration {
  /** The operations the session's provider can run on it now, from the stored session. */
  session(session: Session): SessionOps;
  /** Extra folders this session may read through local file links; paired devices never use them. None when absent. */
  localRoots?(session: Session): Promise<readonly string[]>;
  /**
   * What stops the session, read before Delete removes its row, so a session still starting is ended too (PRD R120); null when nothing of it runs
   * that Switchboard ends.
   */
  stopTarget(session: Session): StopTarget | null;
  /**
   * Stops or releases the session the action names, whose row Delete may have removed (PRD R39, R40, R95, R120), and passes the result to
   * `settle`, which reports it to the flow. A release the provider puts off or skips, as while a terminal is attached, settles nothing.
   */
  stop(action: StopAction, settle: (failure: StopFailure | null) => Promise<void>): Promise<void>;
  /** Its own work on the server's minute timer, such as releasing sessions idle past the limit (PRD R107); absent with none. */
  wake?(): void;
  /**
   * Reads the given started sessions of its own, from the server's roster timer and for a session whose usage limit's next attempt is due; a
   * failed read leaves its sessions as they are (PRD R93, R94, R95). A turn end carries the limit it ended at (architecture.md § Rate limits).
   * A read that joins a session, as Codex's, first asks `current` whether the session is still one to read, since a stop can end it meanwhile;
   * one that is not stays as it is.
   */
  observe(sessions: Session[], current?: (session: Session) => boolean): Promise<Observations>;
  /** Stops the timers and watches it started and closes its connections, once no operation of the server uses them; never ends a session. */
  close(): void;
  /** Whether the server finds its CLI. */
  available(settings: ProviderValues): Promise<boolean>;
  /**
   * Its configured model, '' for its CLI's default, and the New session form's choices (PRD R122); `named` holds the other models settings.json
   * names that may be its own: the triage model and its task playbooks' models, without those another registered provider owns.
   */
  models(settings: ProviderValues, named: readonly string[]): Promise<{ configured: string; choices: ModelChoice[] }>;
  /** Triage in its CLI (PRD R18). */
  classify(input: ClassifyInput, settings: ProviderValues): Promise<ClassifyResult>;
  /** Its choices for a new session, with `newUuid` for the IDs it picks; no side effect. */
  prepare(settings: ProviderValues, newUuid: () => string): SessionLaunch;
  /**
   * Starts a session with what `prepare` chose and resolves once it runs. A start that may have run without confirmation resolves `pending` and never
   * an error, so it is not retried while it may run; the server fails a start that throws (PRD R41, R93).
   */
  start(action: StartAction): Promise<StartResult>;
  /**
   * Settles its sessions a server that stopped left in flight, without sending a prompt again (PRD R43): a `starting` one, and an ended one a read
   * found running again under its stored launch, which it holds again before it first awaits, since the roster read that found it does not wait
   * (PRD R95). It answers for the starting ones only. One that joins each session in turn, as Codex's, first asks `current` as `observe` does, and
   * leaves out a session that is not.
   */
  reconcile(sessions: Session[], current?: (session: Session) => boolean): Promise<Reconciled[]>;
  /** Installs Switchboard's hooks for it, and has its CLI trust them where it must; the error to show, or null. */
  installHooks(): Promise<string | null>;
  /** Why an interactive session cannot start in it now, such as while Install hooks is off; null when it can. */
  interactiveRefusal(): string | null;
  /** Whether the server follows its sessions' turns now, without which their conversation is read-only, as Claude's while Install hooks is off. */
  followsTurns(): boolean;
  instructions: ProviderInstructions;
  /**
   * What its session-start hook gives `session`, the session of it the hook's native ID names, again after a compaction or a resume (PRD R23);
   * null for none.
   */
  restore(session: Session, source: 'compact' | 'resume'): Restored | null;
}
