import { handle } from '../flow.js';
import type { FlowAction, FlowEvent, FlowResult } from '../flow.js';
import type { ProviderInstructions, SessionLaunch } from '../../providers/provider.js';
import { sessionViewOf } from '../../providers/provider.js';
import type { PolledTicket } from '../../sources/source.js';
import { parsePlaybook } from '../../settings/playbook.js';
import { reportTools } from '../../reports/reports.js';
import type { Playbook } from '../../settings/playbook.js';
import { DEFAULT_SETTINGS } from '../../settings/settings.js';
import type { Settings, SourceIdentity } from '../../settings/settings.js';
import { Store } from '../../db/store.js';
import { BUILT_IN_SESSIONS, PROVIDERS, providerSettings } from '../../providers/test/providers.js';
import { migrated } from '../../db/test/migrated.js';

export const T0 = Date.UTC(2026, 9, 3, 12, 0, 0);
export const MINUTE = 60_000;
export const HOUR = 60 * MINUTE;
export const REPORT = 'node "C:/home/.switchboard/server.js" report';

const PLAYBOOKS: Record<string, unknown> = {
  'triage:github': { description: 'GitHub triage', kind: 'triage', template: 'Classify the GitHub issue.' },
  'triage:zoho': { description: 'Zoho triage', kind: 'triage', rates: true, template: 'Triage the support case.' },
  'dev:develop': { description: 'Plan and build the change', autoStart: true, requiresWorktree: true, reports: ['done', 'worktree'], template: '/sb-plan {{ticket.sourceKey}}' },
  'dev:question': { description: 'Answer a question', permissionMode: 'plan', model: 'opus', reports: ['approval'], template: 'Answer {{ticket.title}}.\n{{ticket.context}}' },
  'support:defect': { description: 'Research a defect', autoStart: true, workdir: 'repoRoot', reports: ['done'], template: 'Research {{ticket.sourceKey}} in {{ticket.url}}.' },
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

export function settings(patch: { sessions?: Partial<Settings['sessions']>; triage?: Partial<Settings['triage']>; schedules?: Settings['schedules'] } = {}): Settings {
  return {
    plugins: [],
    sessions: { ...DEFAULT_SETTINGS.sessions, ...patch.sessions },
    triage: { ...DEFAULT_SETTINGS.triage, ...patch.triage },
    sources: {
      github: { kind: 'github', pollIntervalSeconds: 300, repoRoot: 'D:/git/widgets', triagePlaybook: 'triage:github', setupPrompt: '/init-worktree {{ticket.sourceKey}}', namespace: '', options: {} },
      zoho: { kind: 'zoho', pollIntervalSeconds: 300, repoRoot: 'D:/git/support', triagePlaybook: 'triage:zoho', setupPrompt: '', namespace: 'support', options: {} },
    },
    adhoc: DEFAULT_SETTINGS.adhoc,
    schedules: patch.schedules ?? {},
    alerts: DEFAULT_SETTINGS.alerts,
    voice: DEFAULT_SETTINGS.voice,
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
  settings: Settings;
  playbooks: Map<string, Playbook>;
  /** The report tools; a test registers its own beside the built-ins. */
  readonly reports = reportTools();
  #sessions = 0;
  #uuids = 0;
  /** Sessions whose conversation holds an unanswered question card, as the server reads it (PRD R103). */
  readonly questionCards = new Set<string>();

  /**
   * `store`: one opened from a file, such as a migrated database; an in-memory one by default. `sessions`: how many sessions an earlier harness
   * started in that store, so new session IDs follow theirs.
   */
  constructor(options: { settings?: Settings; playbooks?: Map<string, Playbook>; store?: Store; sessions?: number } = {}) {
    this.store = options.store ?? migrated.open();
    this.#sessions = options.sessions ?? 0;
    this.settings = options.settings ?? settings();
    this.playbooks = options.playbooks ?? playbooks();
  }

  /** The built-in providers' choices for a new session, with this harness's UUIDs; none for another provider. */
  prepare(provider: string): SessionLaunch {
    return BUILT_IN_SESSIONS[provider]?.prepare(this.settings, () => `uuid-${++this.#uuids}`) ?? {};
  }

  /** What the built-in providers' sessions are told about asking. */
  instructions(provider: string): Pick<ProviderInstructions, 'questionReport' | 'ask'> | undefined {
    return BUILT_IN_SESSIONS[provider]?.instructions;
  }

  send(event: FlowEvent): FlowResult {
    return this.store.transaction(() =>
      handle(this.store, event, { now: this.now, settings: this.settings, playbooks: this.playbooks, report: REPORT, reports: this.reports, newSessionId: () => `s${++this.#sessions}`, prepare: (provider) => this.prepare(provider), providerRefusal: (provider) => (BUILT_IN_SESSIONS[provider] === undefined ? 'Choose Claude or Codex.' : null), interactiveRefusal: (provider) => BUILT_IN_SESSIONS[provider]?.interactiveRefusal?.(this.settings.sessions.installHooks) ?? null, stopTarget: (session) => BUILT_IN_SESSIONS[session.provider]?.stopTarget(session) ?? null, view: (session) => sessionViewOf(PROVIDERS, session), providerSettings, instructions: (provider) => this.instructions(provider), questionCard: (id) => this.questionCards.has(id) }),
    );
  }

  /** The server's start: ends the active sessions the built-in providers no longer run, as the server asks them; none sends nothing. */
  endLegacy(): FlowAction[] {
    const sessions = this.store.sessions.activeSessions().flatMap((session) => {
      const end = BUILT_IN_SESSIONS[session.provider]?.legacy?.(session) ?? null;

      return end === null ? [] : [{ sessionId: session.id, ...end }];
    });

    return sessions.length === 0 ? [] : this.act({ type: 'end-legacy', sessions });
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

    // A held Claude session's ID and launch are chosen before its start (PRD R93).
    this.act({ type: 'session-started', sessionId: action.sessionId, nativeSessionId: action.nativeSessionId ?? null, shortId, ...(action.launchId === undefined ? {} : { launchId: action.launchId }) });

    return action.sessionId;
  }

  /** Makes a started Claude session one an earlier server ran in Claude's background service, which no server starts now (PRD R93). */
  legacy(sessionId: string): string {
    this.store.sessions.updateSession(sessionId, { codeMode: false, withoutCodeMode: false, launchId: null });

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
