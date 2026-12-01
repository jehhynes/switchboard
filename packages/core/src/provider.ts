import type { ClassifyInput, ClassifyResult } from './classifier.js';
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

/** An agent a session can run in (PRD R22). The hub registers each by its ID; what knows the agent's CLI stays in its package. */
export interface ProviderKind {
  label: string;
  /** Its mark: SVG path data in a 24 by 24 box. */
  icon: string;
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
