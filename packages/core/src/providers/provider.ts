import type { ClassifyInput, ClassifyResult } from './classifier.js';
import type { Field } from '../settings/field.js';
import type { ProviderFields, Session } from '../model.js';
import type { Playbook } from '../settings/playbook.js';
import type { Settings } from '../settings/settings.js';
import type { Observations, Reconciled, StartAction, StartResult, StopAction, StopFailure } from './runner.js';

/** A provider as the web page draws it: its ID, its name, and its mark as SVG path data in a 24 by 24 box, drawn in the text colour. */
export interface ProviderDescriptor {
  id: string;
  label: string;
  icon: string;
}

/** A model the New session form's Model list offers: what is sent, and what it shows. */
export interface ModelChoice {
  id: string;
  label: string;
}

/**
 * What a provider chooses for a new session before it starts: stored with the session and sent with its start, so a server restarted during the
 * start finds it (PRD R93). `fields` is the provider's own record of how it runs the session, which only the provider reads.
 */
export interface SessionLaunch {
  nativeSessionId?: string;
  launchId?: string;
  fields?: ProviderFields;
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

/** The provider's dark-to-light terminal colour mapping, as hex RGB strings. */
export interface TerminalColorMap {
  text: Readonly<Record<string, string>>;
  background: Readonly<Record<string, string>>;
}

/** Data the page uses to draw a session's terminal without running provider code. */
export interface TerminalDescriptor {
  lightColors: TerminalColorMap;
}

/** What a waiting session waits on: a prompt before it starts (PRD R41), a permission prompt or the operator's answer (PRD R70). */
export type WaitKind = 'start-prompt' | 'permission' | 'question';

/**
 * What the server shows and offers for a session that only its provider knows, from the stored session alone: rows, the read model, the console,
 * the conversation view and History read it instead of the provider's own fields.
 */
export interface ProviderSessionView {
  /** Its short ID as the page shows it (PRD R78). */
  displayId: string | null;
  /** The console terminal’s appearance, supplied by its provider. */
  console?: TerminalDescriptor;
  /**
   * The server holds its process, or holds it again once a resume starts: its waits are answered in its terminal, Switchboard continues it after a
   * limit, and the page's composer works with it (PRD R95, R107, R111).
   */
  held: boolean;
  /** The server keeps its process between turns until Stop, Delete or the idle limit ends it, rather than releasing it once it is no longer needed (PRD R39, R95). */
  keptBetweenTurns: boolean;
  /**
   * How Open in terminal reaches it through the server (PRD R28, R95): `attach`, the server's attach terminal by its Switchboard session ID, in every
   * state; `native`, its own terminal on its native ID, which the server runs; null for neither.
   */
  terminal: 'attach' | 'native' | null;
  /** The fields the messages that open its terminal carry, which the terminal they start reads. */
  terminalFields: Readonly<Record<string, string | boolean>>;
  /** Its CLI's arguments that resume it by its native ID; null without one. */
  resumeArgs: readonly string[] | null;
  /** A message sent to it once it has ended resumes it first (PRD R107). */
  messageResumes: boolean;
  /** Stop session ends it in every active state, starting and released included, not only while it runs in the background. */
  stopsWhileActive: boolean;
  /** The server follows its turns through hooks, so its composer is read-only while Install hooks is off. */
  needsHooks: boolean;
  /** The mode it runs in, which tooltips name, such as `Code Mode`; null for none. */
  mode: string | null;
  /** The mode Open in terminal's tooltips name for the session it attaches to; null to name none. */
  attachMode: string | null;
  /** What it waits on while `waiting`; null in any other state. */
  waitsOn: WaitKind | null;
  /** Who asks what, for the tooltip of a start or permission prompt it waits on in its terminal; null while it waits on none there. */
  asks: string | null;
  /**
   * Who continues it once a usage limit its CLI waits for resets (`LimitReading.cli`), for the row and History, such as `Claude Code continues on its
   * own`; null when only Switchboard continues it.
   */
  limitContinues: string | null;
  /** Why the page never sends it a message, such as one running in the operator's own window; null for a held session. */
  noMessages: string | null;
  /** Why the page has no console for it; null when it has one. */
  noConsole: string | null;
}

/** What the server knows of a provider without running it: enough to check settings.json and draw its settings and sessions. */
export interface ProviderDeclaration {
  label: string;
  /** Its mark: SVG path data in a 24 by 24 box. */
  icon: string;
  settings: ProviderSettings;
  /** Whether a model name is one of its models, so triage in another provider uses that provider's default model instead (PRD R18). */
  ownsModel(model: string): boolean;
  /** A session of it as the server shows it; it reads the stored session only. */
  view(session: Session): ProviderSessionView;
  /**
   * The variables of its sessions' shells that the report and register commands send to the server, by which it tells the session or copy that
   * ran the command (PRD R78, R81); none when it tells none.
   */
  environment?: readonly string[];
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

  return { displayId: session.shortId, held: false, keptBetweenTurns: false, terminal: null, terminalFields: {}, resumeArgs: null, messageResumes: false, stopsWhileActive: false, needsHooks: false, mode: null, attachMode: null, waitsOn: session.state === 'waiting' ? 'question' : null, asks: null, limitContinues: null, noMessages: unknown, noConsole: `Switchboard has no provider ${session.provider}, so this session has no console here.` };
}

/** Why a message or resume cannot reach a session (architecture.md § Typing a message). */
export const SESSION_ENDED = 'The session has ended.';
/** Why an ended session cannot resume: only its work item's latest session continues the work. */
export const NOT_LATEST = 'A newer session of this work item started; this one cannot resume.';

/** `POST /attach`'s answer: the holder to connect to and the session to attach, or why not, with its HTTP status. */
export type AttachResult = { port: number; token: string; session: string } | { refused: string; status: 404 | 409 };

/**
 * What a session's provider needs to stop it, which travels in the stop action because Delete removes the session's row before the stop runs
 * (target-architecture.md § 4.4). Only the provider's own `stop` reads `data`.
 */
export interface StopTarget {
  sessionId: string;
  /** The registered provider's ID. */
  provider: string;
  shortId: string | null;
  /** How the provider runs the session, in its own form; absent for its default. */
  data?: unknown;
}

/** What the server can do with one session through its provider; an operation the session cannot do is left out. */
export interface SessionOps {
  /** The terminal holder session the attach client joins, resumed first when it has ended (PRD R95). */
  attach?(): Promise<AttachResult>;
  /** Resumes the ended session without a terminal (PRD R95, R107): why not, or null. */
  resume?(): Promise<string | null>;
  /** A client outside Switchboard resumed the ended session, as Open in terminal does, so Switchboard follows it (PRD R107). */
  resumedElsewhere?(): void;
  /** Starts the terminal the Console shows for the session when the holder holds no live one; rejects with why not (PRD R107). */
  openConsole?(): Promise<void>;
  /** Ends the session's Console terminal, if the holder holds one, without ending the session. */
  closeConsole?(): Promise<void>;
  /**
   * Why a report from the caller whose variables `environment` holds is refused, such as a copy of the session a fork retired (PRD R78); null
   * to take it. Every caller may report for a session without it.
   */
  authorizeReport?(environment: Readonly<Record<string, string>>): string | null;
}

/** Why a session an earlier server ran ends at the server's start, and whether its process is stopped (`ProviderKind.legacy`). */
export interface LegacyEnd {
  cause: string;
  stop: boolean;
}

/** A live session a provider found to register (PRD R81). */
export interface FoundSession {
  nativeSessionId: string;
  shortId: string;
  cwd: string;
}

/**
 * What a provider's `register` answers the caller of the register command (PRD R81): the session Switchboard has for it, `already` when it had it
 * before this request, which a retry after a lost reply is answered with again, or why not.
 */
export type Registration = { session: Session; already: boolean } | { refused: string };

/** The instructions a session gets again from its session-start hook, and the session they are for. */
export interface Restored {
  session: Session;
  text: string;
}

/** An agent a session can run in (PRD R22). The server registers each by its ID; what knows the agent's CLI stays in its package. */
export interface ProviderKind extends ProviderDeclaration {
  /** The operations the session's provider can run on it now, from the stored session. */
  session(session: Session): SessionOps;
  /** Extra folders this session may read through local file links; paired devices never use them. */
  localRoots?(session: Session): Promise<readonly string[]>;
  /**
   * What stops the session, read before Delete removes its row, so a session still starting is ended too (PRD R120); null when nothing of it runs
   * that Switchboard ends, such as a session in the operator's own window.
   */
  stopTarget(session: Session): StopTarget | null;
  /**
   * Stops or releases the session the action names, whose row Delete may have removed (PRD R39, R40, R95, R120), and passes the result to
   * `settle`, which reports it to the flow. A release the provider puts off or skips, as while a terminal is attached, settles nothing.
   */
  stop(action: StopAction, settle: (failure: StopFailure | null) => Promise<void>): Promise<void>;
  /** Its own work on the server's minute timer, such as releasing sessions idle past the limit (PRD R107). */
  wake?(): void;
  /**
   * Reads the given started sessions of its own, from the server's roster timer and for a session whose usage limit's next attempt is due; a
   * failed read leaves its sessions as they are (PRD R93, R94, R95). A turn end carries the limit it ended at (architecture.md § Rate limits).
   */
  observe(sessions: Session[]): Promise<Observations>;
  /** Starts its own timers and watches, such as of hook markers, with the server's. */
  open?(): void;
  /** Stops what `open` started; a read in progress then changes nothing. */
  close?(): void;
  /** Whether the server finds its CLI. */
  available(settings: Settings): Promise<boolean>;
  /** Its configured model, '' for its CLI's default, and the New session form's choices (PRD R122). */
  models(settings: Settings, playbooks: Iterable<Playbook>): Promise<{ configured: string; choices: ModelChoice[] }>;
  /** Triage in its CLI (PRD R18). */
  classify(input: ClassifyInput, settings: Settings): Promise<ClassifyResult>;
  /** Its choices for a new session, with `newUuid` for the IDs it picks; no side effect. */
  prepare(settings: Settings, newUuid: () => string): SessionLaunch;
  /**
   * Starts a session with what `prepare` chose and resolves once it runs. A start that may have run without confirmation resolves `pending` and never
   * an error, so it is not retried while it may run; the server fails a start that throws (PRD R41, R93).
   */
  start(action: StartAction): Promise<StartResult>;
  /**
   * Settles its sessions a server that stopped left in flight, without sending a prompt again (PRD R43): a `starting` one, and an ended one a read
   * found running again under its stored launch, which it holds again before it first awaits, since the roster read that found it does not wait
   * (PRD R95). It answers for the starting ones only.
   */
  reconcile(sessions: Session[]): Promise<Reconciled[]>;
  /** Installs Switchboard's hooks for it, and has its CLI trust them where it must; the error to show, or null. None when it has no hooks. */
  installHooks?(): Promise<string | null>;
  /** Why an interactive session cannot start in it now, such as while Install hooks is off (`installHooks`); null when it can. */
  interactiveRefusal?(installHooks: boolean): string | null;
  /**
   * At the server's start: why an active session an earlier server ran in a way this one no longer runs ends now, since nothing observes it, and
   * whether its process is stopped; null for a session it still runs (PRD R93, R107).
   */
  legacy?(session: Session): LegacyEnd | null;
  instructions: ProviderInstructions;
  /**
   * What its session-start hook gives the session again after a compaction or a resume (PRD R23): for `session`, the session of it that
   * `nativeSessionId` names, or with null, asked of every provider, for an ID no session has, such as a fork not adopted yet. Null for none.
   */
  restore?(session: Session | null, nativeSessionId: string, source: 'compact' | 'resume'): Restored | null;
  /**
   * Registers the session that ran the register command, whose variables `environment` holds (PRD R81), with `add`, which refuses or registers
   * it; the provider calls it in the same turn as its last checks, so no other registration runs between them. Null when no session of it ran it.
   */
  register?(environment: Readonly<Record<string, string>>, add: (live: FoundSession) => string | null): Promise<Registration | null>;
}
