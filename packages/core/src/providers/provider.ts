import type { ClassifyInput, ClassifyResult } from './classifier.js';
import type { Field } from '../settings/field.js';
import type { LimitReading, Session } from '../model.js';
import type { Playbook } from '../settings/playbook.js';
import type { Settings } from '../settings/settings.js';
import type { StopAction, StopFailure } from './runner.js';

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
 * start finds it (PRD R93). Only the provider's own runner reads it.
 */
export interface SessionLaunch {
  nativeSessionId?: string;
  launchId?: string;
  codeMode?: true;
  withoutCodeMode?: true;
  execution?: 'app-server';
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

/**
 * What the server shows and offers for a session that only its provider knows, from the stored session alone: rows, the list view, the console,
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

  return { displayId: session.shortId, held: false, keptBetweenTurns: false, terminal: null, terminalFields: {}, resumeArgs: null, messageResumes: false, stopsWhileActive: false, needsHooks: false, mode: null, noMessages: unknown, noConsole: `Switchboard has no provider ${session.provider}, so this session has no console here.` };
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
  /** A roster read found the ended session running under its launch, as after a stopped server resumed it, so Switchboard holds it again (PRD R95). */
  revive?(): void;
  /** Starts the terminal the Console shows for the session when the holder holds no live one; rejects with why not (PRD R107). */
  openConsole?(): Promise<void>;
  /** Ends the session's Console terminal, if the holder holds one, without ending the session. */
  closeConsole?(): Promise<void>;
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
  /** Reads its fast signals of its sessions' state without starting a process, such as hook markers, and reports what changed (PRD R93). */
  readSignals?(): void;
  /** The usage or rate limit the session's ended turn shows beyond what its observation read, or null (architecture.md § Rate limits). */
  limit?(session: Session): LimitReading | null;
  /**
   * When the operator last typed in the session's own terminal, which the server's typing never sets: null for never, undefined when it cannot
   * tell. The server leaves a session the operator typed in since its limit to them (architecture.md § Rate limits).
   */
  typedAt?(session: Session): Promise<number | null | undefined>;
  /** Whether the server finds its CLI. */
  available(settings: Settings): Promise<boolean>;
  /** Its configured model, '' for its CLI's default, and the New session form's choices (PRD R122). */
  models(settings: Settings, playbooks: Iterable<Playbook>): Promise<{ configured: string; choices: ModelChoice[] }>;
  /** Triage in its CLI (PRD R18). */
  classify(input: ClassifyInput, settings: Settings): Promise<ClassifyResult>;
  /** Its choices for a new session, with `newUuid` for the IDs it picks; no side effect. */
  prepare(settings: Settings, newUuid: () => string): SessionLaunch;
  instructions: ProviderInstructions;
}
