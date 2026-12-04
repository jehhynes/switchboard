import { copyFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { HistoryEvent, Session, Store as StoreType, WorkItemStatus } from '@switchboard/core';
import { afterAll, describe, expect, it } from 'vitest';
import { LINK_KINDS } from '../../test/linkKinds.js';

// The recorded times and their words are in the zone the fixture was recorded in, whatever the machine's. The zone is set before the modules
// load, because their time formatters take it when they are created.
const zone = process.env['TZ'];
process.env['TZ'] = 'America/New_York';

const { sessionViewOf, Store } = await import('@switchboard/core');
const { PERMISSION_PROMPT, START_PROMPT } = await import('@switchboard/claude');
const { PERMISSION_PROMPT: CODEX_APPROVAL } = await import('@switchboard/codex');
const { sessionView, stateView } = await import('../../conversation/conversation.js');
const { listView, openOf } = await import('../listView.js');
const { historyView, sessionOpen } = await import('../history.js');
const { controlsOf, limitTexts, mainControl, mainTitle, startPromptText, terminalCommand } = await import('../rows.js');
const { BUILT_IN_PROVIDERS } = await import('../../runtime.js');
const { buildSnapshot } = await import('../snapshot.js');
const { inputs, T0 } = await import('./snapshotFixtures.js');
const { HISTORY_PROVIDERS } = await import('../../test/viewFixtures.js');

afterAll(() => {
  if (zone === undefined) {
    delete process.env['TZ'];
  } else {
    process.env['TZ'] = zone;
  }
});

// Every kind of session each consumer of a session's provider facts draws: rows, the list view, the console, the conversation view and History.
// Recorded before those consumers asked the provider, so each reads the same after.

const LIMIT = { kind: 'usage' as const, window: '5h', resetsAt: T0 + 3_600_000, exact: true, cli: true, message: null, since: T0, at: T0, launchId: null, attempts: 0, nextAt: T0 + 3_600_000 };
const THREAD = '019a2b3c-4d5e-6f70-8192-a3b4c5d6e7f8';

const VARIANTS: Record<string, { status: WorkItemStatus; session: Partial<Session> }> = {
  'claude held running': { status: 'running', session: { codeMode: true } },
  'claude held starting': { status: 'running', session: { codeMode: true, state: 'starting', shortId: null } },
  'claude held start prompt': { status: 'running', session: { codeMode: true, state: 'waiting', stateDetail: START_PROMPT } },
  'claude held without Code Mode permission': { status: 'running', session: { codeMode: true, withoutCodeMode: true, state: 'waiting', stateDetail: PERMISSION_PROMPT } },
  'claude held permission': { status: 'running', session: { codeMode: true, state: 'waiting', stateDetail: PERMISSION_PROMPT } },
  'claude held question': { status: 'running', session: { codeMode: true, state: 'waiting' } },
  'claude held released': { status: 'running', session: { codeMode: true, state: 'idle', released: true } },
  'claude held limit': { status: 'running', session: { codeMode: true, state: 'failed', stateDetail: 'rate_limit', rateLimit: LIMIT } },
  'claude held ended': { status: 'blocked', session: { codeMode: true, state: 'ended', endedAt: T0 } },
  'claude registered held permission': { status: 'running', session: { codeMode: true, registered: true, state: 'waiting', stateDetail: PERMISSION_PROMPT } },
  'claude registered held ended without Code Mode': { status: 'blocked', session: { codeMode: true, withoutCodeMode: true, registered: true, state: 'ended', endedAt: T0 } },
  'claude registered in its window': { status: 'running', session: { registered: true, external: true, released: true, state: 'idle' } },
  'claude registered ended': { status: 'blocked', session: { registered: true, released: true, state: 'ended', endedAt: T0 } },
  'claude background running': { status: 'running', session: {} },
  'claude background ended': { status: 'blocked', session: { released: true, state: 'ended', endedAt: T0 } },
  'claude background ended at a limit': { status: 'blocked', session: { released: true, state: 'ended', endedAt: T0, rateLimit: LIMIT } },
  'codex thread running': { status: 'running', session: { provider: 'codex', execution: 'app-server', nativeSessionId: THREAD, shortId: THREAD } },
  'codex thread starting': { status: 'running', session: { provider: 'codex', execution: 'app-server', nativeSessionId: THREAD, shortId: null, state: 'starting' } },
  'codex no thread starting': { status: 'running', session: { provider: 'codex', execution: 'app-server', nativeSessionId: null, shortId: null, state: 'starting' } },
  'codex thread permission': { status: 'running', session: { provider: 'codex', execution: 'app-server', nativeSessionId: THREAD, shortId: THREAD, state: 'waiting', stateDetail: CODEX_APPROVAL } },
  'codex thread question': { status: 'running', session: { provider: 'codex', execution: 'app-server', nativeSessionId: THREAD, shortId: THREAD, state: 'waiting' } },
  'codex thread released': { status: 'running', session: { provider: 'codex', execution: 'app-server', nativeSessionId: THREAD, shortId: THREAD, state: 'idle', released: true } },
  'codex thread limit': { status: 'running', session: { provider: 'codex', execution: 'app-server', nativeSessionId: THREAD, shortId: THREAD, state: 'failed', stateDetail: 'rate_limit', rateLimit: { ...LIMIT, cli: false } } },
  'codex thread ended': { status: 'blocked', session: { provider: 'codex', execution: 'app-server', nativeSessionId: THREAD, shortId: THREAD, state: 'ended', endedAt: T0 } },
  'codex no thread ended': { status: 'blocked', session: { provider: 'codex', execution: 'app-server', nativeSessionId: null, shortId: null, state: 'ended', endedAt: T0 } },
  'codex exec running': { status: 'running', session: { provider: 'codex', nativeSessionId: THREAD, shortId: THREAD } },
  'codex exec ended': { status: 'blocked', session: { provider: 'codex', nativeSessionId: THREAD, shortId: THREAD, released: true, state: 'ended', endedAt: T0 } },
};

// A database migrated once, which each case copies: migrating a new database per case was nearly all of this suite's time, enough to pass
// Vitest's limit on a loaded machine.
const folder = mkdtempSync(join(tmpdir(), 'session-views-'));
const migrated = join(folder, 'migrated.db');
let copies = 0;

Store.open(migrated).close();

function stored(patch: Partial<Session>, status: WorkItemStatus): { store: StoreType; session: Session } {
  const file = join(folder, `case-${++copies}.db`);

  copyFileSync(migrated, file);

  const store = Store.open(file);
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
    external: false,
    ...patch,
  });

  return { store, session: store.sessions.session('s1')! };
}

function views(patch: Partial<Session>, status: WorkItemStatus) {
  const { store, session } = stored(patch, status);
  const shown = sessionViewOf(BUILT_IN_PROVIDERS, session);
  const held = [{ session: 's1', label: 'gh 7', workItemId: 1, key: 'gh 7', nativeSessionId: session.nativeSessionId, cwd: 'D:/git/app', state: session.state, idleSince: T0, memoryBytes: null, clients: 0, exitedAt: null, exitCode: null, orphan: false }];
  const snapshot = buildSnapshot(store, { ...inputs(), held }, BUILT_IN_PROVIDERS);
  const item = snapshot.workItems[0]!;
  const list = listView(snapshot, T0, 'C:/w', LINK_KINDS);
  const main = mainControl(item);
  const history = store.ticketHistory(1)!;

  store.close();
  const started: HistoryEvent = { id: 1, at: T0 - 300_000, type: 'session-started', actor: 'server', ticketId: 1, workItemId: 1, sessionId: 's1', detail: {}, refused: null, fact: null, changes: [] };
  const state = { id: 'st-1', sessionId: 's1', workItemId: 1, replyId: null, at: T0, headline: 'Working', body: null, turnEnded: false, seenAt: null };

  return {
    rows: {
      controls: controlsOf(item).map(({ label, message, confirm }) => ({ label, message, ...(confirm === undefined ? {} : { confirm }) })),
      main: main === null ? null : { label: main.label, title: mainTitle(item, main) },
      terminal: terminalCommand(item),
      startPrompt: startPromptText(item),
      limit: limitTexts(item, T0),
    },
    // The windows' files are joined with the platform's separator; the recording keeps forward slashes so it reads the same on every platform.
    list: forwardSlashes({ rows: list.groups.flatMap((group) => group.rows), held: list.held ?? null, open: openOf(item, 'C:/w') }),
    console: shown.noConsole,
    conversation: { hooks: sessionView(session, shown, true, true), withoutHooks: sessionView(session, shown, true, false), state: stateView(state, session, shown) },
    history: {
      open: sessionOpen(session, HISTORY_PROVIDERS.view(session)),
      entries: historyView({ ...history, events: [started, ...history.events] }, T0, HISTORY_PROVIDERS).sections.flatMap((section) => section.entries.map(({ text, shortId, links }) => ({ text, shortId, links }))),
    },
  };
}

/** The value with every backslash in its text turned into a forward slash. */
function forwardSlashes<T>(value: T): T {
  return JSON.parse(JSON.stringify(value).replaceAll('\\\\', '/')) as T;
}

describe('session views', () => {
  it('read the same for every kind of session', async () => {
    const recorded = Object.fromEntries(Object.entries(VARIANTS).map(([name, { status, session }]) => [name, views(session, status)]));

    await expect(`${JSON.stringify(recorded, null, 2)}\n`).toMatchFileSnapshot('./fixtures/session-views.json');
  });

  it("offer nothing the server cannot do for a session of a provider that is not registered, and never a built-in provider's", () => {
    for (const patch of [{ state: 'ended', endedAt: T0, released: true }, { state: 'idle', released: true }, { state: 'waiting', codeMode: true }, { execution: 'app-server', state: 'ended', endedAt: T0 }] as Partial<Session>[]) {
      const shown = views({ provider: 'acme', ...patch }, patch.state === 'ended' ? 'blocked' : 'running');

      expect(shown.rows.terminal).toBeNull();
      expect(shown.rows.controls.map((control) => control.label)).not.toContain('Open in terminal');
      expect(shown.list.open).toBeNull();
      expect(shown.list.held).toEqual([expect.objectContaining({ terminal: null })]);
      expect(shown.history.open).toBeNull();
      expect(shown.history.entries.flatMap((entry) => entry.links)).toEqual([]);
      expect(shown.console).toBe('Switchboard has no provider acme, so this session has no console here.');
      expect(shown.conversation.hooks).toMatchObject({ provider: 'acme', conversation: 'none', reason: 'Switchboard has no provider acme, so this session takes no messages here.' });
      expect(JSON.stringify(shown)).not.toMatch(/claude|codex|Code Mode/i);
    }
  });
});
