import type { HistoryEvent, Store as StoreType } from '../../db/store.js';
import type { Session, WorkItemStatus } from '@volant/domain/model';
import { describe, expect, it } from 'vitest';
import { LINK_KINDS } from '../../test/linkKinds.js';
import { WORK_ACTIONS } from '../../test/workActions.js';
import { sessionViewOf } from '@volant/domain/providers/provider';
import { PERMISSION_PROMPT, START_PROMPT, heldRecord } from '@volant/claude';
import { PERMISSION_PROMPT as CODEX_APPROVAL, threadRecord } from '@volant/codex';
import { sessionView, stateView } from '../../conversation/conversation.js';
import { pageList, readModel } from '../readModel.js';
import { historyView, sessionOpen } from '../history.js';
import { limitTexts, startPromptText } from '../rows.js';
import { BUILT_IN_PROVIDERS } from '../../test/providers.js';
import { buildSnapshot, repoNamesOf } from '../snapshot.js';
import { inputs, T0 } from './snapshotFixtures.js';
import { HISTORY_PROVIDERS } from '../../test/viewFixtures.js';
import { migrated } from '../../test/migrated.js';
import { BUILT_IN_KEY_LABELS } from '../../test/sourcePlugins.js';

// Every kind of session each consumer of a session's provider facts draws: rows, the read model, the console, the conversation view and History.
// Recorded before those consumers asked the provider, so each reads the same after.

const LIMIT = { kind: 'usage' as const, window: '5h', resetsAt: T0 + 3_600_000, exact: true, cli: true, message: null, since: T0, at: T0, launchId: null, attempts: 0, nextAt: T0 + 3_600_000 };
const THREAD = '019a2b3c-4d5e-6f70-8192-a3b4c5d6e7f8';

const VARIANTS: Record<string, { status: WorkItemStatus; session: Partial<Session> }> = {
  'claude held running': { status: 'running', session: { providerRecord: heldRecord(true) } },
  'claude held starting': { status: 'running', session: { providerRecord: heldRecord(true), state: 'starting', shortId: null } },
  'claude held start prompt': { status: 'running', session: { providerRecord: heldRecord(true), state: 'waiting', stateDetail: START_PROMPT } },
  'claude held without Code Mode permission': { status: 'running', session: { providerRecord: heldRecord(false), state: 'waiting', stateDetail: PERMISSION_PROMPT } },
  'claude held permission': { status: 'running', session: { providerRecord: heldRecord(true), state: 'waiting', stateDetail: PERMISSION_PROMPT } },
  'claude held question': { status: 'running', session: { providerRecord: heldRecord(true), state: 'waiting' } },
  'claude held released': { status: 'running', session: { providerRecord: heldRecord(true), state: 'idle', released: true } },
  'claude held limit': { status: 'running', session: { providerRecord: heldRecord(true), state: 'failed', stateDetail: 'rate_limit', rateLimit: LIMIT } },
  'claude held ended': { status: 'blocked', session: { providerRecord: heldRecord(true), state: 'ended', endedAt: T0 } },
  'claude background running': { status: 'running', session: {} },
  'claude background ended': { status: 'blocked', session: { released: true, state: 'ended', endedAt: T0 } },
  'claude background ended at a limit': { status: 'blocked', session: { released: true, state: 'ended', endedAt: T0, rateLimit: LIMIT } },
  'codex thread running': { status: 'running', session: { provider: 'codex', providerRecord: threadRecord(null), nativeSessionId: THREAD, shortId: THREAD } },
  'codex thread starting': { status: 'running', session: { provider: 'codex', providerRecord: threadRecord(null), nativeSessionId: THREAD, shortId: null, state: 'starting' } },
  'codex no thread starting': { status: 'running', session: { provider: 'codex', providerRecord: threadRecord(null), nativeSessionId: null, shortId: null, state: 'starting' } },
  'codex thread permission': { status: 'running', session: { provider: 'codex', providerRecord: threadRecord(null), nativeSessionId: THREAD, shortId: THREAD, state: 'waiting', stateDetail: CODEX_APPROVAL } },
  'codex thread question': { status: 'running', session: { provider: 'codex', providerRecord: threadRecord(null), nativeSessionId: THREAD, shortId: THREAD, state: 'waiting' } },
  'codex thread released': { status: 'running', session: { provider: 'codex', providerRecord: threadRecord(null), nativeSessionId: THREAD, shortId: THREAD, state: 'idle', released: true } },
  'codex thread limit': { status: 'running', session: { provider: 'codex', providerRecord: threadRecord(null), nativeSessionId: THREAD, shortId: THREAD, state: 'failed', stateDetail: 'rate_limit', rateLimit: { ...LIMIT, cli: false } } },
  'codex thread ended': { status: 'blocked', session: { provider: 'codex', providerRecord: threadRecord(null), nativeSessionId: THREAD, shortId: THREAD, state: 'ended', endedAt: T0 } },
  'codex no thread ended': { status: 'blocked', session: { provider: 'codex', providerRecord: threadRecord(null), nativeSessionId: null, shortId: null, state: 'ended', endedAt: T0 } },
  'codex exec running': { status: 'running', session: { provider: 'codex', nativeSessionId: THREAD, shortId: THREAD } },
  'codex exec ended': { status: 'blocked', session: { provider: 'codex', nativeSessionId: THREAD, shortId: THREAD, released: true, state: 'ended', endedAt: T0 } },
};

function stored(patch: Partial<Session>, status: WorkItemStatus): { store: StoreType; session: Session } {
  const store = migrated.open();
  const ticket = store.work.insertTicket({ source: 'github', sourceKey: '7', ref: '#7', repo: '', sourceId: null, title: 'Inbox badge', url: 'https://example.com/acme/app/issues/7', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: 'D:/git/app' } as never);
  const item = store.work.insertWorkItem({ ticketId: ticket.id, playbook: 'dev:fix', status, createdAt: T0 } as never);

  store.sessions.insertSession({
    id: 's1',
    workItemId: item.id,
    kind: 'task',
    provider: 'claude',
    nativeSessionId: 'aaaa1111-native',
    shortId: 'aaaa1111',
    cwd: 'D:/git/app',
    state: 'running',
    stateAt: T0,
    stateDetail: null,
    outcome: null,
    outcomeDetail: null,
    startedAt: T0 - 300_000,
    endedAt: null,
    released: false,
    releasing: false,
    question: null,
    reports: ['stage', 'done'],
    retiredIds: [],
    ...patch,
  });

  return { store, session: store.sessions.session('s1')! };
}

function views(patch: Partial<Session>, status: WorkItemStatus) {
  const { store, session } = stored(patch, status);
  const shown = sessionViewOf(BUILT_IN_PROVIDERS, session);
  const held = [{ terminal: 's1', session: 's1', role: 'agent', label: 'gh 7', workItemId: 1, key: 'gh 7', nativeSessionId: session.nativeSessionId, cwd: 'D:/git/app', state: session.state, idleSince: T0, memoryBytes: null, clients: 0, exitedAt: null, exitCode: null, orphan: false }];
  const snapshot = buildSnapshot(store, { ...inputs(), held }, BUILT_IN_PROVIDERS);
  const item = snapshot.workItems[0]!;
  const list = readModel(snapshot, T0, 'C:/w', LINK_KINDS, WORK_ACTIONS);
  const history = store.ticketHistory(1)!;

  store.close();
  const started: HistoryEvent = { id: 1, at: T0 - 300_000, type: 'session-started', actor: 'server', ticketId: 1, workItemId: 1, sessionId: 's1', refused: null, fact: { type: 'session-started' }, changes: [] };
  const state = { id: 'st-1', sessionId: 's1', workItemId: 1, replyId: null, at: T0, headline: 'Working', body: null, seenAt: null };

  return {
    rows: {
      startPrompt: startPromptText(item),
      limit: limitTexts(item, T0),
    },
    console: shown.noConsole,
    // The windows' files are joined with the platform's separator; the recording keeps forward slashes so it reads the same on every platform.
    page: forwardSlashes({ rows: pageList(list, snapshot).flatMap((group) => group.rows), held: list.held ?? null }),
    // With Install hooks off, Claude cannot track a session; Codex needs no hooks.
    conversation: { hooks: sessionView(session, shown, true, true), withoutHooks: sessionView(session, shown, true, session.provider !== 'claude'), state: stateView(state, session, session.id, shown) },
    history: {
      open: sessionOpen(session, HISTORY_PROVIDERS.view(session)),
      entries: historyView({ ...history, events: [started, ...history.events] }, T0, HISTORY_PROVIDERS, BUILT_IN_KEY_LABELS).sections.flatMap((section) => section.entries.map(({ text, shortId, links }) => ({ text, shortId, links }))),
    },
  };
}

/** The value with every backslash in its text turned into a forward slash. */
function forwardSlashes<T>(value: T): T {
  return JSON.parse(JSON.stringify(value).replaceAll('\\\\', '/')) as T;
}

describe('session views', () => {
  it('read the same for every kind of session', async () => {
    const shown = Object.entries(VARIANTS).map(([name, { status, session }]) => [name, views(session, status)] as const);
    const recorded = Object.fromEntries(shown.map(([name, { page: _page, ...rest }]) => [name, rest]));

    await expect(`${JSON.stringify(recorded, null, 2)}\n`).toMatchFileSnapshot('./fixtures/session-views.json');
    // The page's rows and held sessions window of each.
    await expect(`${JSON.stringify(Object.fromEntries(shown.map(([name, { page }]) => [name, page])), null, 2)}\n`).toMatchFileSnapshot('./fixtures/session-views-page.json');
  });

  it("offer nothing the server cannot do for a session of a provider that is not registered, and never a built-in provider's", () => {
    for (const patch of [{ state: 'ended', endedAt: T0, released: true }, { state: 'idle', released: true }, { state: 'waiting', providerRecord: heldRecord(true) }, { providerRecord: threadRecord(null), state: 'ended', endedAt: T0 }] as Partial<Session>[]) {
      const shown = views({ provider: 'acme', ...patch }, patch.state === 'ended' ? 'blocked' : 'running');

      expect(shown.history.open).toBeNull();
      expect(shown.history.entries.flatMap((entry) => entry.links)).toEqual([]);
      expect(shown.console).toBe('Volant Code has no provider acme, so this session has no console here.');
      expect(shown.conversation.hooks).toMatchObject({ provider: 'acme', conversation: 'none', reason: 'Volant Code has no provider acme, so this session takes no messages here.' });
      expect(JSON.stringify(shown)).not.toMatch(/claude|codex|Code Mode/i);
    }
  });
});

describe("rows' line 2", () => {
  /** The rows of a store holding one work item per ticket of `tickets`, with GitHub's default repository acme/widgets and the given primary repository. */
  function rows(primaryRepo: string, tickets: Array<{ source: string; key: string; ref?: string; repo?: string; repoRoot?: string; playbook: string | null; status?: WorkItemStatus; prompt?: string; interactive?: boolean }>) {
    const store = migrated.open();
    const base = inputs();
    const settings = {
      ...base.settings,
      repos: [
        { name: 'acme/app', folder: 'D:/git/app' },
        { name: 'contoso-labs/app', folder: 'D:/git/contoso-app' },
        { name: 'acme/widgets', folder: 'D:/git/widgets' },
        { name: 'fabrikam/portal', folder: 'D:/git/portal' },
      ],
      primaryRepo,
      sources: {
        github: { kind: 'github', pollIntervalSeconds: 300, repository: '', triagePlaybook: '', setupPrompt: '', namespace: 'dev', options: {}, identity: { defaultRepository: { repository: 'acme/widgets', setting: 'repo' }, labels: [], claims: [] } },
        zoho: { kind: 'zoho', pollIntervalSeconds: 300, repository: 'fabrikam/portal', triagePlaybook: '', setupPrompt: '', namespace: 'support', options: {} },
      },
    };

    for (const one of tickets) {
      const ticket = store.work.insertTicket({ source: one.source, sourceKey: one.key, ref: one.ref ?? '', repo: one.repo ?? '', sourceId: null, title: one.key, url: one.source === 'adhoc' ? '' : `https://example.test/${one.key}`, assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: one.repoRoot ?? '' } as never);

      store.work.insertWorkItem({ ticketId: ticket.id, playbook: one.playbook, status: one.status ?? 'unstarted', taskPrompt: one.prompt ?? null, interactive: one.interactive ?? false, createdAt: T0 } as never);
    }

    const snapshot = buildSnapshot(store, { ...base, settings }, BUILT_IN_PROVIDERS);

    return new Map(readModel(snapshot, T0, 'C:/w', LINK_KINDS, WORK_ACTIONS).groups.flatMap((group) => group.rows).map((row) => [row.title, row]));
  }

  const TICKETS = [
    { source: 'github', key: '18941', ref: '#18941', repo: 'acme/widgets', playbook: 'dev:review-pr' },
    { source: 'github', key: 'contoso-labs/app#7', ref: 'contoso-labs/app#7', repo: 'contoso-labs/app', playbook: 'dev:fix-bug' },
    { source: 'zoho', key: '104233', ref: '#104233', playbook: null, status: 'triaging' as const },
    { source: 'adhoc', key: '12', ref: '#12', repoRoot: 'd:\\git\\app\\packages\\poller', playbook: null, prompt: 'Fix the poller' },
    { source: 'adhoc', key: '13', ref: '#13', repoRoot: 'D:/scratch/notes', playbook: null, interactive: true },
  ];

  it('names each repository but the primary one, qualifying a name two known repositories share, and a folder no repository holds by its name', () => {
    // Windows, where folders compare without case and either separator.
    onPlatform('win32', () => {
      const shown = rows('acme/widgets', TICKETS);

      // The primary repository, here GitHub's default, is never named.
      expect(shown.get('18941')).not.toHaveProperty('repo');
      expect(shown.get('contoso-labs/app#7')!.repo).toEqual({ text: 'contoso-labs/app', title: 'contoso-labs/app' });
      // A Zoho ticket is in its source's repository; its name is unique, so it shows alone.
      expect(shown.get('104233')!.repo).toEqual({ text: 'portal', title: 'fabrikam/portal' });
      // An ad-hoc folder inside a listed repository's folder is that repository, compared case and separator blind.
      expect(shown.get('12')!.repo).toEqual({ text: 'acme/app', title: 'acme/app' });
      expect(shown.get('13')!.repo).toEqual({ text: 'notes', title: 'D:/scratch/notes' });
      // The same ad-hoc folder's repository is hidden once it is the primary one.
      expect(rows('acme/app', TICKETS).get('12')).not.toHaveProperty('repo');
    });
  });

  it("gives a source's reference without its repository, and an ad-hoc row none", () => {
    const shown = rows('', TICKETS);

    expect(['18941', 'contoso-labs/app#7', '104233', '12', '13'].map((title) => shown.get(title)!.ref)).toEqual(['#18941', '#7', '#104233', undefined, undefined]);
  });

  it('marks a stand-in playbook, which search still matches, and a real one not', () => {
    const shown = rows('', TICKETS);

    expect(shown.get('18941')).toMatchObject({ playbook: 'dev:review-pr' });
    expect(shown.get('18941')).not.toHaveProperty('standIn');
    expect(['104233', '12', '13'].map((title) => [shown.get(title)!.playbook, shown.get(title)!.standIn])).toEqual([
      ['support:triage', true],
      ['ad-hoc', true],
      ['session', true],
    ]);
    expect(shown.get('12')!.search).toContain('ad-hoc');
    expect(shown.get('104233')!.search).toContain('support:triage');
  });
});

describe('repoNamesOf', () => {
  it("names each known repository without its owner unless another shares its name, counting listed, stored, default and labelled repositories", () => {
    const base = inputs().settings;
    const settings = {
      ...base,
      repos: [{ name: 'acme/app', folder: 'D:/git/app' }, { name: 'notes', folder: 'D:/notes' }],
      sources: {
        github: { kind: 'github', pollIntervalSeconds: 300, repository: '', triagePlaybook: '', setupPrompt: '', namespace: '', options: {}, identity: { defaultRepository: { repository: 'acme/widgets', setting: 'repo' }, labels: [{ repository: 'beta/app', setting: 'labels.beta/app', label: 'dash' }], claims: [] } },
      },
    };

    expect(repoNamesOf(settings, { github: ['fabrikam/portal', 'acme/widgets'] })).toEqual({
      'acme/app': 'acme/app',
      'beta/app': 'beta/app',
      notes: 'notes',
      'fabrikam/portal': 'portal',
      'acme/widgets': 'widgets',
    });
  });
});

/** Runs `run` as if on `platform`, which decides how folders compare. */
function onPlatform(platform: NodeJS.Platform, run: () => void): void {
  const own = Object.getOwnPropertyDescriptor(process, 'platform')!;

  try {
    Object.defineProperty(process, 'platform', { value: platform });
    run();
  } finally {
    Object.defineProperty(process, 'platform', own);
  }
}
