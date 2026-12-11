import { handle } from '../flow.js';
import type { FlowAction, FlowEvent, FlowResult } from '../flow.js';
import type { ModeSupport, ProviderInstructions, SessionLaunch } from '../../../../domain/src/contract/provider.js';
import type { ProviderSettings } from '@volant/shared/routes/settingsRoutes';
import type { SessionMode } from '../../../../domain/src/model.js';
import { providerValues, sessionViewOf } from '../../../../domain/src/providers/provider.js';
import type { PolledTicket, SourceIdentity } from '../../../../domain/src/contract/source.js';
import { parsePlaybook } from '../../../../domain/src/settings/playbook.js';
import { reportTools } from '../../../../domain/src/reports/reports.js';
import type { Playbook } from '../../../../domain/src/settings/playbook.js';
import { parseSettings } from '../../../../domain/src/settings/settings.js';
import type { Settings } from '../../../../domain/src/settings/settings.js';
import { Store } from '../../db/store.js';
import { builtInSessions, PROVIDERS, providerSettings } from '../../../../domain/src/providers/test/providers.js';
import { migrated } from '../../db/test/migrated.js';

const defaults = parseSettings('{}', PROVIDERS);
if ('errors' in defaults) throw new Error(JSON.stringify(defaults.errors));
const DEFAULT_SETTINGS = defaults.settings;

export const T0 = Date.UTC(2026, 9, 3, 12, 0, 0);
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const REPORT = 'node "C:/home/.volant/server.js" report';

const PLAYBOOKS: Record<string, unknown> = {
  'triage:github': { description: 'GitHub triage', kind: 'triage', template: 'Classify the GitHub issue.' },
  'triage:zoho': { description: 'Zoho triage', kind: 'triage', rates: true, template: 'Triage the support case.' },
  'dev:develop': { description: 'Plan and build the change', autoStart: true, requiresWorktree: true, reports: ['done', 'worktree'], template: '/plan-feature {{ticket.sourceKey}}' },
  'dev:question': { description: 'Answer a question', permissionMode: 'plan', model: 'opus', reports: ['approval'], template: 'Answer {{ticket.title}}.\n{{ticket.context}}' },
  'support:defect': { description: 'Research a defect', autoStart: true, reports: ['done'], template: 'Research {{ticket.sourceKey}} in {{ticket.url}}.' },
};

export function playbooks(names: string[] = Object.keys(PLAYBOOKS), extra: Record<string, unknown> = {}): Map<string, Playbook> {
  const all = { ...PLAYBOOKS, ...extra };
  const result = new Map<string, Playbook>();

  for (const name of [...names, ...Object.keys(extra)]) {
    const parsed = parsePlaybook(name, all[name], PROVIDERS);

    if ('error' in parsed) {
      throw new Error(`${name}: ${parsed.error}`);
    }

    result.set(name, parsed.playbook);
  }

  return result;
}

/** The identity a source kind gives a source whose default repository is `repo`, as GitHub's does. */
export function defaultRepositoryIdentity(repo: string): SourceIdentity {
  return { defaultRepository: { repository: repo, setting: 'repo' }, labels: [], claims: [] };
}

export function settings(patch: { sessions?: Partial<Settings['sessions']>; triage?: Partial<Settings['triage']>; schedules?: Settings['schedules']; repos?: Settings['repos'] } = {}): Settings {
  return {
    plugins: [],
    sessions: { ...DEFAULT_SETTINGS.sessions, ...patch.sessions },
    triage: { ...DEFAULT_SETTINGS.triage, ...patch.triage },
    repos: patch.repos ?? [
      { name: 'widgets', folder: 'D:/git/widgets' },
      { name: 'support', folder: 'D:/git/support' },
      { name: 'research', folder: 'D:/git/research' },
    ],
    primaryRepo: '',
    sources: {
      github: { kind: 'github', pollIntervalSeconds: 300, repository: 'widgets', triagePlaybook: 'triage:github', setupPrompt: '/init-worktree {{ticket.sourceKey}}', namespace: '', options: {} },
      zoho: { kind: 'zoho', pollIntervalSeconds: 300, repository: 'support', triagePlaybook: 'triage:zoho', setupPrompt: '', namespace: 'support', options: {} },
    },
    schedules: patch.schedules ?? {},
    alerts: DEFAULT_SETTINGS.alerts,
    web: DEFAULT_SETTINGS.web,
  };
}

export function issue(key: string, assigned = true): PolledTicket {
  return { sourceKey: key, ref: `#${key}`, repo: '', sourceId: null, title: `Issue ${key}`, url: `https://github.com/acme/widgets/issues/${key}`, assigned, pool: false, sortAt: null, enteredAt: null };
}

/** Drives the flow against an in-memory store with a settable clock and sequential session IDs. */
export class Harness {
  readonly store: Store;
  now = T0;
  /** Why a session takes no message from the page, by its ID; one not here takes one. */
  readonly noMessages = new Map<string, string>();
  settings: Settings;
  playbooks: Map<string, Playbook>;
  /** The report tools; a test registers its own beside the built-ins. */
  readonly reports = reportTools();
  #sessions = 0;
  #uuids = 0;
  /** The built-in providers' session parts, which read Install hooks from this harness's settings. */
  readonly #providers = builtInSessions(() => this.settings.sessions.installHooks);
  /** Sessions whose conversation holds an unanswered question card, as the server reads it. */
  readonly questionCards = new Set<string>();
  /** The sessions the server's resume guard holds leftover pids for. */
  readonly guarded = new Set<string>();
  /** Modes a test declares for a built-in provider in place of its own; one that switches keeps its mode setting in `sessions.<provider>.mode`. */
  readonly #modes: Readonly<Record<string, ModeSupport>>;

  /**
   * `store`: one opened from a file; an in-memory one by default. `sessions`: how many sessions an earlier harness
   * started in that store, so new session IDs follow theirs.
   */
  constructor(options: { settings?: Settings; playbooks?: Map<string, Playbook>; store?: Store; sessions?: number; modes?: Readonly<Record<string, ModeSupport>> } = {}) {
    this.#modes = options.modes ?? {};
    this.store = options.store ?? migrated.open();
    this.#sessions = options.sessions ?? 0;
    this.settings = options.settings ?? settings();
    this.playbooks = options.playbooks ?? playbooks();
  }

  /** The built-in providers' choices for a new session, with this harness's UUIDs; none for another provider. */
  prepare(provider: string, mode: SessionMode): SessionLaunch {
    const kind = this.#providers[provider];

    return kind === undefined ? {} : kind.prepare(providerValues(this.settings.sessions, providerSettings(provider)!), () => `uuid-${++this.#uuids}`, mode);
  }

  /** The settings a provider declares, with its mode setting while a test has it switch modes. */
  providerSettings(provider: string): ProviderSettings | undefined {
    const declared = providerSettings(provider);

    if (declared === undefined || this.#modes[provider]?.run !== 'switch') {
      return declared;
    }

    const field = { key: `${provider}.mode`, label: 'Mode', type: 'select', default: 'terminal', options: ['terminal', 'structured'] } as const;

    return { ...declared, fields: [...declared.fields, field], launch: { ...declared.launch, mode: field.key } };
  }

  /** What the built-in providers' sessions are told about asking. */
  instructions(provider: string): Pick<ProviderInstructions, 'questionReport' | 'ask'> | undefined {
    return this.#providers[provider]?.instructions;
  }

  send(event: FlowEvent): FlowResult {
    return this.store.transaction(() =>
      handle(this.store, event, { now: this.now, settings: this.settings, playbooks: this.playbooks, report: REPORT, reports: this.reports, newSessionId: () => `s${++this.#sessions}`, prepare: (provider, mode) => this.prepare(provider, mode), modes: (provider) => this.#modes[provider] ?? this.#providers[provider]?.modes, providerRefusal: (provider) => (this.#providers[provider] === undefined ? 'Choose Claude or Codex.' : null), interactiveRefusal: (provider) => this.#providers[provider]?.interactiveRefusal() ?? null, stopTarget: (session) => this.#providers[session.provider]?.stopTarget(session) ?? null, view: (session) => sessionViewOf(PROVIDERS, session), providerSettings: (provider) => this.providerSettings(provider), instructions: (provider) => this.instructions(provider), questionCard: (id) => this.questionCards.has(id), guarded: (id) => this.guarded.has(id), refusesMessages: (session) => this.noMessages.get(session.id) ?? null }),
    );
  }

  /** Sends an event that must not be refused, returning its actions. */
  act(event: FlowEvent): FlowAction[] {
    const result = this.send(event);

    if (result.refused !== null) {
      throw new Error(`Refused: ${result.refused}`);
    }

    return result.actions;
  }

  poll(...tickets: PolledTicket[]): FlowAction[] {
    return this.act({ type: 'poll', source: 'github', tickets });
  }

  /** Succeeds the triage of the given action with the playbook. */
  triaged(action: FlowAction | undefined, playbook: string): FlowAction[] {
    if (action?.type !== 'triage') {
      throw new Error(`Expected a triage action, got ${JSON.stringify(action)}`);
    }

    return this.act({ type: 'triage-succeeded', triageId: action.triageId, context: `Context ${action.ticket.sourceKey}`, playbook, immediacy: null, severity: null, model: 'claude-sonnet-5' });
  }

  started(action: FlowAction | undefined, shortId = 'abc12345'): string {
    if (action?.type !== 'start-session') {
      throw new Error(`Expected a start-session action, got ${JSON.stringify(action)}`);
    }

    // A held Claude session's ID and launch are chosen before its start.
    this.act({ type: 'session-started', sessionId: action.sessionId, nativeSessionId: action.nativeSessionId ?? null, shortId, ...(action.launchId === undefined ? {} : { launchId: action.launchId }) });

    return action.sessionId;
  }

  /** Makes a started Claude session one Volant Code does not hold in its terminal holder, as an earlier server ran it. */
  legacy(sessionId: string): string {
    this.store.sessions.updateSession(sessionId, { providerRecord: null, launchId: null });

    return sessionId;
  }

  report(sessionId: string, report: Extract<FlowEvent, { type: 'report' }>['report']): FlowResult {
    return this.send({ type: 'report', sessionId, report });
  }

  item(id: number) {
    return this.store.work.workItem(id)!;
  }

  /** The work item's approval, or null. */
  approval(id: number) {
    return this.store.work.approval(id);
  }

  status(id: number): string {
    return this.item(id).status;
  }
}
