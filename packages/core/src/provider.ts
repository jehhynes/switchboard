import type { ClassifyInput, ClassifyResult } from './classifier.js';
import type { Session } from './model.js';
import type { Playbook } from './playbook.js';
import type { Settings } from './settings.js';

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
 * What a provider chooses for a new session before it starts: stored with the session and sent with its start, so a hub restarted during the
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

/**
 * A provider's setting in settings.json's `sessions` object: checked by its type when the file loads, and drawn as a field on its Sessions card,
 * or on Advanced under Programs or Experiments (PRD R22, R54).
 */
export interface ProviderField {
  /** Its key under `sessions`, with `.` for a nested key, such as `model` or `codex.permissionMode`. */
  key: string;
  label: string;
  /** `path` is text that cannot be empty, such as an executable. */
  type: 'text' | 'path' | 'select' | 'boolean';
  help?: string;
  /** The value when the key is unset. */
  default: string | boolean;
  /** Shown in an empty field in place of the default, such as `Claude's default`. */
  hint?: string;
  /** A select's choices. */
  options?: readonly string[];
  place: 'card' | 'programs' | 'experiments';
}

/** What a provider adds to settings.json: its settings, and those of them a session of it starts with. */
export interface ProviderSettings {
  fields: readonly ProviderField[];
  /** The permission modes its sessions can run in, which a playbook run in it may name. */
  permissionModes: readonly string[];
  /** The keys of its fields that hold a new session's permission mode and model, which a task playbook's own override (PRD R22). */
  launch: { permissionMode: string; model: string };
}

/**
 * What the hub shows and offers for a session that only its provider knows, from the stored session alone: rows, the list view, the console,
 * the conversation view and History read it instead of the provider's own fields.
 */
export interface SessionView {
  /** Its short ID as the page shows it (PRD R78). */
  displayId: string | null;
  /**
   * The hub holds its process, or holds it again once a resume starts: its waits are answered in its terminal, Switchboard continues it after a
   * limit, and the page's composer works with it (PRD R95, R107, R111).
   */
  held: boolean;
  /**
   * How Open in terminal reaches it through the hub (PRD R28, R95): `attach`, the hub's attach terminal by its Switchboard session ID, in every
   * state; `native`, its own terminal on its native ID, which the hub runs; null for neither.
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
  /** The hub follows its turns through hooks, so its composer is read-only while Install hooks is off. */
  needsHooks: boolean;
  /** The mode it runs in, which tooltips name, such as `Code Mode`; null for none. */
  mode: string | null;
  /** Why the page never sends it a message, such as one running in the operator's own window; null for a held session. */
  noMessages: string | null;
  /** Why the page has no console for it; null when it has one. */
  noConsole: string | null;
}

/** What the hub knows of a provider without running it: enough to check settings.json and draw its settings and sessions. */
export interface ProviderDeclaration {
  label: string;
  /** Its mark: SVG path data in a 24 by 24 box. */
  icon: string;
  settings: ProviderSettings;
  /** Whether a model name is one of its models, so triage in another provider uses that provider's default model instead (PRD R18). */
  ownsModel(model: string): boolean;
  /** A session of it as the hub shows it; it reads the stored session only. */
  view(session: Session): SessionView;
}

/** The registered providers' declarations, by ID, in registration order; the first is the default `sessions.provider`. */
export type ProviderDeclarations = readonly (readonly [string, ProviderDeclaration])[];

/** `session` as its provider shows it; a session of a provider that is not registered is shown with nothing the hub can do with it. */
export function sessionViewOf(providers: ProviderDeclarations, session: Session): SessionView {
  const provider = providers.find(([id]) => id === session.provider)?.[1];

  if (provider !== undefined) {
    return provider.view(session);
  }

  const unknown = `Switchboard has no provider ${session.provider}, so this session takes no messages here.`;

  return { displayId: session.shortId, held: false, terminal: null, terminalFields: {}, resumeArgs: null, messageResumes: false, stopsWhileActive: false, needsHooks: false, mode: null, noMessages: unknown, noConsole: `Switchboard has no provider ${session.provider}, so this session has no console here.` };
}

/** An agent a session can run in (PRD R22). The hub registers each by its ID; what knows the agent's CLI stays in its package. */
export interface ProviderKind extends ProviderDeclaration {
  /** Whether the hub finds its CLI. */
  available(settings: Settings): Promise<boolean>;
  /** Its configured model, '' for its CLI's default, and the New session form's choices (PRD R122). */
  models(settings: Settings, playbooks: Iterable<Playbook>): Promise<{ configured: string; choices: ModelChoice[] }>;
  /** Triage in its CLI (PRD R18). */
  classify(input: ClassifyInput, settings: Settings): Promise<ClassifyResult>;
  /** Its choices for a new session, with `newUuid` for the IDs it picks; no side effect. */
  prepare(settings: Settings, newUuid: () => string): SessionLaunch;
  instructions: ProviderInstructions;
}
