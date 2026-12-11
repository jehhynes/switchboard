import { sessionViewOf } from '@volant/domain/providers/provider';
import type { Approval, Session as StoredSession } from '@volant/domain/model';
import { BUILT_IN_PROVIDERS } from './providers.js';
import type { PoolView, Snapshot, WorkItemView } from '../read-model/snapshot.js';
import type { HistoryProviders } from '../read-model/history.js';
import { PROVIDER_LABELS, PROVIDERS } from './helpers.js';
import { BUILT_IN_KEY_LABELS } from './sourcePlugins.js';

// Fixtures for the rows and the read model, which build from a snapshot.

/** History's providers: the built-in ones' views and labels. */
export const HISTORY_PROVIDERS: HistoryProviders = {
  view: (session) => sessionViewOf(BUILT_IN_PROVIDERS, session),
  label: (id) => BUILT_IN_PROVIDERS.find(([one]) => one === id)?.[1].label ?? id,
  limitContinues: (id) => BUILT_IN_PROVIDERS.find(([one]) => one === id)?.[1].limitContinues ?? null,
};

export const NOW = Date.UTC(2026, 9, 3, 12);

export type Session = WorkItemView['sessions'][number];
export type Triage = NonNullable<WorkItemView['triage']>;
type ConversationState = NonNullable<WorkItemView['state']>;

/**
 * A session as rows show it, with its provider's view of it from `patch` too. The view is not enumerable, so a test can store the session as it is
 * and compare it with a stored one.
 */
export function session(patch: Partial<Session> = {}): Session {
  const stored: StoredSession = {
    id: 's1',
    workItemId: 1,
    kind: 'task',
    provider: 'claude',
    nativeSessionId: 'aaaa1111-native',
    shortId: 'aaaa1111',
    cwd: 'D:/git/widgets',
    state: 'running',
    stateAt: NOW,
    stateDetail: null,
    outcome: null,
    outcomeDetail: null,
    startedAt: NOW - 5 * 60_000,
    endedAt: null,
    released: false, releasing: false, question: null, retiredIds: [],
    reports: ['stage', 'done', 'link'],
    ...patch,
  };

  return Object.defineProperty(stored, 'view', { value: patch.view ?? sessionViewOf(BUILT_IN_PROVIDERS, stored), enumerable: false }) as Session;
}

/** A work item's approval of `/publish`, with no summary or draft unless the patch gives them. */
export function approvalOf(workItemId: number, patch: Partial<Approval> = {}): Approval {
  return { workItemId, prompt: '/publish', summary: null, draft: null, state: 'none', approved: false, ...patch };
}

export function item(id: number, patch: Partial<WorkItemView> = {}): WorkItemView {
  return {
    id,
    ticketId: id,
    playbook: 'dev:develop',
    status: 'running',
    taskPrompt: null,
    guidance: null,
    warning: null,
    error: null,
    unassignedAt: null,
    queuedAt: null,
    createdAt: NOW,
    statusAt: NOW,
    runStartedAt: NOW,
    readyAt: patch.status === 'awaiting-approval' || patch.status === 'finished' ? NOW : null,
    arrivedAt: null,
    doneAt: null,
    doneReason: null,
    approval: null,
    ticket: { id, source: 'github', sourceKey: String(100 + id), ref: `#${100 + id}`, number: String(100 + id), repo: '', sourceId: null, title: `Issue <${id}>`, url: `https://github.com/o/r/issues/${100 + id}`, assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: NOW, repoRoot: '', adhocKey: null, blockers: [] },
    triage: null,
    state: null,
    focus: `https://github.com/o/r/issues/${100 + id}`,
    sessions: [],
    worktree: null,
    links: [],
    comments: [],
    returned: 0,
    moved: false,
    approvalSends: false,
    reopenable: true,
    playbookChoices: [],
    waits: [],
    providerLabels: PROVIDER_LABELS,
    latestProvider: patch.sessions?.at(-1)?.provider ?? 'claude',
    limitContinues: BUILT_IN_PROVIDERS.find(([one]) => one === (patch.sessions?.at(-1)?.provider ?? 'claude'))?.[1].limitContinues ?? null,
    ...patch,
  };
}

export function snapshot(items: WorkItemView[], patch: Partial<Snapshot> = {}): Snapshot {
  return {
    workItems: items,
    pool: [],
    playbooks: [
      { name: 'dev:develop', description: 'Build it' },
      { name: 'support:defect', description: 'Research a defect' },
    ],
    repos: [
      { name: 'widgets', folder: 'D:/git/widgets' },
      { name: 'support', folder: 'D:/git/support' },
    ],
    schedules: [{ name: 'self-review', playbook: 'ops:performance-review' }],
    autoStart: true,
    sources: ['github'],
    sourceStates: [{ name: 'github', kind: 'github', label: 'github', enabled: true }],
    namespaces: { github: 'dev', zoho: 'support', adhoc: '' },
    configDir: 'C:\\Users\\me\\.claude\\volant',
    errors: { settings: null, playbooks: [], hooks: null, sources: {} },
    repoKeys: { labels: BUILT_IN_KEY_LABELS, defaultRepositories: { github: 'o/r' }, prefixes: {} },
    providers: PROVIDERS,
    ...patch,
  };
}

/** A state of session `s1`, current unless `patch` says otherwise. */
export function workState(headline: string, at: number, patch: Partial<ConversationState> = {}): ConversationState {
  return { id: `st-${at}`, sessionId: 's1', workItemId: 1, replyId: null, at, headline, body: null, seenAt: at, ...patch };
}

export function triage(patch: Partial<Triage> = {}): Triage {
  return { id: 1, ticketId: 1, workItemId: 1, context: 'Issue text', playbook: 'dev:develop', immediacy: null, severity: null, focus: null, model: null, startedAt: NOW, endedAt: NOW, error: null, ...patch };
}

export function pool(id: number, patch: Partial<PoolView> = {}): PoolView {
  const ticket = { ...item(id).ticket, assigned: false, pool: true };

  return { ticket, triage: triage({ ticketId: id, workItemId: null }), focus: ticket.url, links: [], returned: 0, playbookChoices: [], ...patch };
}
