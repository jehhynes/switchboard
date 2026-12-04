import type { Playbook, Session, Settings, Store as StoreType, Ticket, WorkItem } from '@switchboard/core';
import { describe, expect, it } from 'vitest';
import { LINK_KINDS } from '../../test/linkKinds.js';
import { WORK_ACTIONS } from '../../test/workActions.js';
import { parsePlaybooks, parseSettings, Store } from '@switchboard/core';
import { BUILT_IN_PROVIDERS } from '../../runtime.js';
import { listView } from '../listView.js';
import { pageHeader, pageList, pageRow } from '../pageList.js';
import { boardTicketsOf } from '../boardTickets.js';
import { DoneSearch } from '../doneSearch.js';
import { buildSnapshot } from '../snapshot.js';
import { inputs } from './snapshotFixtures.js';

// A store holding every kind of record a row shows, read into the page's rows, its header, the bell's notices, the held sessions window, the
// extension's board cards and the list's search further back (PRD R27, R47, R51, R52, R60, R63, R67, R87, R94). Recorded before the rows were
// built from the store in one batched projection, so each reads the same after.

const T0 = Date.UTC(2026, 10, 19, 17);
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const WINDOWS = 'C:/w';

function settings(): Settings {
  const file = {
    sessions: { concurrency: 2 },
    sources: { github: { pollIntervalSeconds: 300, repoRoot: 'D:/git/app', namespace: 'dev', triagePlaybook: 'triage:github' }, adhoc: { repoRoot: 'D:/scratch' } },
  };
  const parsed = parseSettings(JSON.stringify(file), BUILT_IN_PROVIDERS);

  if ('errors' in parsed) {
    throw new Error(JSON.stringify(parsed.errors));
  }

  return parsed.settings;
}

function playbooks(): Array<[string, Playbook]> {
  const entries: Record<string, unknown> = {
    'triage:github': { description: 'Triage', kind: 'triage', template: 'Classify.' },
    'dev:fix': { description: 'Fix a bug', returnOf: ['dev:old'], template: 'Fix {{ticket.title}}.' },
    'dev:old': { description: 'An older fix', template: 'Fix {{ticket.title}}.' },
    'dev:release': { description: 'Release a case', reports: ['approval', 'paste'], approvalSends: true, template: 'Release {{ticket.title}}.' },
  };
  const { playbooks: parsed, errors } = parsePlaybooks(entries, BUILT_IN_PROVIDERS);

  if (errors.length > 0) {
    throw new Error(JSON.stringify(errors));
  }

  return [...parsed];
}

type Seed = { store: StoreType; ticket(number: number, patch?: Partial<Ticket>): Ticket; item(ticket: Ticket, patch?: Partial<WorkItem>): WorkItem; session(item: WorkItem, id: string, patch?: Partial<Session>): void };

function seed(): Seed {
  const store = Store.open(':memory:');

  return {
    store,
    ticket: (number, patch = {}) =>
      store.work.insertTicket({ source: 'github', sourceKey: String(number), ref: `#${number}`, repo: 'acme/app', number: String(number), sourceId: null, title: `Ticket ${number}`, url: `https://github.com/acme/app/issues/${number}`, assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: T0 - 2 * DAY, lastPolledAt: T0, repoRoot: 'D:/git/app', ...patch }),
    item: (ticket, patch = {}) =>
      store.work.insertWorkItem({ ticketId: ticket.id, playbook: 'dev:fix', status: 'running', taskPrompt: null, guidance: null, reportedPrompt: null, warning: null, error: null, unassignedAt: null, queuedAt: null, createdAt: T0 - DAY, statusAt: T0 - HOUR, runStartedAt: T0 - HOUR, readyAt: null, orderAt: null, arrivedAt: T0 - DAY, doneAt: null, doneReason: null, parentId: null, ...patch }),
    session: (item, id, patch = {}) =>
      store.sessions.insertSession({
        id,
        workItemId: item.id,
        kind: 'task',
        provider: 'claude',
        nativeSessionId: `${id}-native`,
        shortId: `${id}`.padEnd(8, '0'),
        cwd: 'D:/git/app',
        state: 'running',
        stateAt: T0 - 10 * 60_000,
        stateDetail: null,
        outcome: null,
        outcomeDetail: null,
        startedAt: T0 - HOUR,
        endedAt: null,
        released: false,
        releasing: false,
        question: null,
        reports: ['stage', 'done', 'link'],
        retiredIds: [],
        external: false,
        ...patch,
      }),
  };
}

/** A store with a work item in every group, each record a row reads, pool tickets and Done work older than the Done list. */
function seeded(): StoreType {
  const { store, ticket, item, session } = seed();

  // In progress: a running session with a worktree, a state, links, comments and a priority triage; its task report's work item is blocked.
  const badge = ticket(101, { title: 'Fix the badge' });
  const running = item(badge);

  session(running, 'aaaa1111');
  store.work.insertTriage({ ticketId: badge.id, workItemId: running.id, context: 'ctx', playbook: 'dev:fix', immediacy: 'BLOCKING', severity: 'HIGH', focus: 'https://github.com/acme/app/issues/101#issuecomment-1', model: null, startedAt: T0 - DAY, endedAt: T0 - DAY + 60_000, error: null });
  store.work.linkWorktree({ ticketId: badge.id, path: 'D:/git/app/.worktrees/101-badge', branch: '101-badge', linkedBy: 'report' });
  store.work.addLink({ ticketId: badge.id, label: 'Pull request', target: 'https://github.com/acme/app/pull/19002', reportedAt: T0 - HOUR, mentioned: false });
  store.work.addLink({ ticketId: badge.id, label: 'Issue #20087', target: 'https://github.com/acme/app/issues/20087', reportedAt: T0 - HOUR, mentioned: true });
  store.work.addLink({ ticketId: badge.id, label: 'Itself', target: 'https://github.com/acme/app/issues/101', reportedAt: T0 - HOUR, mentioned: false });
  store.work.addComment({ workItemId: running.id, at: T0 - 3 * HOUR, text: 'Check the mobile layout.' });
  store.work.addComment({ workItemId: running.id, at: T0 - 2 * HOUR, text: 'The count is right on desktop.' });
  store.conversations.setState({ id: 'st-1', sessionId: 'aaaa1111', workItemId: running.id, replyId: null, at: T0 - 5 * 60_000, headline: 'Counting the unread badge', body: null });

  const task = ticket(104, { title: 'Fix the flaky test' });

  item(task, { status: 'blocked', error: 'The session ended without a report.', statusAt: T0 - 2 * HOUR, parentId: running.id });

  // A queued work item waiting for a free slot, beside a second running session.
  const second = ticket(105, { title: 'Second run' });
  const secondItem = item(second);

  session(secondItem, 'bbbb2222', { cwd: 'D:/git/app/.worktrees/105', state: 'waiting' });
  item(ticket(106, { title: 'Waits for a slot' }), { status: 'queued', queuedAt: T0 - 30 * 60_000, runStartedAt: null });

  // Returns: two done work items of the playbook it returns, then an unstarted one that counts them (PRD R51).
  const again = ticket(102, { title: 'Badge again' });
  const first = item(again, { status: 'done', playbook: 'dev:old', doneAt: T0 - 20 * DAY, doneReason: 'session', statusAt: T0 - 20 * DAY, createdAt: T0 - 21 * DAY });

  session(first, 'cccc3333', { state: 'ended', endedAt: T0 - 20 * DAY, released: true, startedAt: T0 - 21 * DAY });

  const recent = item(again, { status: 'done', doneAt: T0 - 2 * HOUR, doneReason: 'operator', statusAt: T0 - 2 * HOUR, createdAt: T0 - 3 * DAY });

  session(recent, 'dddd4444', { state: 'ended', endedAt: T0 - 2 * HOUR, released: true, startedAt: T0 - 3 * DAY });
  item(again, { status: 'unstarted', runStartedAt: null, statusAt: T0 - HOUR, createdAt: T0 - HOUR });

  // Awaiting approval with a summary, a draft and two pastes.
  const release = ticket(103, { title: 'Release the case' });
  const approval = item(release, { status: 'awaiting-approval', playbook: 'dev:release', statusAt: T0 - 40 * 60_000 });

  session(approval, 'eeee5555', { state: 'ended', endedAt: T0 - 40 * 60_000, released: true });
  store.work.setApproval({ workItemId: approval.id, prompt: '/release-case 103', summary: 'post the reply', draft: 'D:/drafts/reply.md', state: 'pending' });
  store.work.setPaste({ workItemId: approval.id, label: 'Customer reply', file: 'D:/drafts/reply.md', reportedAt: T0 - 40 * 60_000 });
  store.work.setPaste({ workItemId: approval.id, label: 'Summary', file: 'D:/drafts/summary.md', reportedAt: T0 - 40 * 60_000 });

  // Ready for review in the operator's order, and a snoozed one with its comment.
  item(ticket(107, { title: 'Reviewed second' }), { status: 'finished', readyAt: T0 - 3 * HOUR, statusAt: T0 - 3 * HOUR });
  item(ticket(108, { title: 'Reviewed first' }), { status: 'finished', readyAt: T0 - 2 * HOUR, orderAt: T0 - 4 * HOUR, statusAt: T0 - 2 * HOUR });
  item(ticket(109, { title: 'Snoozed review', snoozed: true, snoozedUntil: T0 + 5 * HOUR, snoozeComment: 'After the release\nand the notes.' }), { status: 'finished', readyAt: T0 - 5 * HOUR, statusAt: T0 - 5 * HOUR });

  // A failed triage, and a typed prompt waiting for Start.
  const failed = ticket(110, { title: 'Triage failed' });

  const failedItem = item(failed, { status: 'failed', playbook: null, error: 'Triage timed out.', runStartedAt: null });

  store.work.insertTriage({ ticketId: failed.id, workItemId: failedItem.id, context: null, playbook: null, immediacy: null, severity: null, focus: null, model: null, startedAt: T0 - 2 * HOUR, endedAt: T0 - HOUR, error: 'Triage timed out.' });
  item(ticket(1, { source: 'adhoc', sourceKey: '1', ref: '', repo: '', number: '', url: '', title: 'Tidy the docs', repoRoot: 'D:/scratch' }), { status: 'unstarted', playbook: null, taskPrompt: 'Tidy the docs', runStartedAt: null });

  // Pool tickets: triaged, triaging, snoozed, and one whose source is off.
  const pooled = ticket(120, { title: 'Pool pick', assigned: false, pool: true, sortAt: T0 - 3 * DAY, arrivedAt: T0 - 3 * DAY });

  store.work.insertTriage({ ticketId: pooled.id, workItemId: null, context: 'ctx', playbook: 'dev:fix', immediacy: 'NON-BLOCKING', severity: 'LOW', focus: null, model: null, startedAt: T0 - DAY, endedAt: T0 - DAY + 60_000, error: null });
  store.work.addLink({ ticketId: pooled.id, label: 'Pull request', target: 'https://github.com/acme/app/pull/19100', reportedAt: T0 - DAY, mentioned: false });

  const triaging = ticket(121, { title: 'Pool triaging', assigned: false, pool: true, sortAt: T0 - 2 * DAY });

  store.work.insertTriage({ ticketId: triaging.id, workItemId: null, context: null, playbook: null, immediacy: null, severity: null, focus: null, model: null, startedAt: T0 - 60_000, endedAt: null, error: null });
  ticket(122, { title: 'Pool snoozed', assigned: false, pool: true, snoozed: true, snoozedUntil: T0 + DAY, sortAt: T0 - DAY });
  ticket(9, { source: 'zoho', sourceKey: '9', ref: '#9', repo: '', number: '', url: 'https://desk.example.test/9', title: 'Off source', assigned: false, pool: true });

  // Done before the Done list, which only the search further back finds.
  const older = item(ticket(130, { title: 'Old badge fix' }), { status: 'done', doneAt: T0 - 40 * DAY, doneReason: 'session', statusAt: T0 - 40 * DAY, createdAt: T0 - 41 * DAY });

  session(older, 'ffff6666', { state: 'ended', endedAt: T0 - 40 * DAY, released: true, startedAt: T0 - 41 * DAY });
  store.work.linkWorktree({ ticketId: older.ticketId, path: 'D:/git/app/.worktrees/130-badge', branch: '130-badge', linkedBy: 'report' });
  item(ticket(131, { title: 'Old docs' }), { status: 'done', doneAt: T0 - 50 * DAY, doneReason: 'operator', statusAt: T0 - 50 * DAY, createdAt: T0 - 51 * DAY });

  return store;
}

describe('the read model of a stored list', () => {
  it('reads the same rows, header, notices, held sessions, board cards and search results', async () => {
    const store = seeded();
    const read = {
      ...inputs(),
      settings: settings(),
      playbooks: playbooks(),
      settingsError: 'settings.json: sessions.concurrency must be at least 1.',
      sourceErrors: { github: 'GitHub did not answer.' },
      enabled: ['github'],
      sources: ['github'],
      kinds: { github: { label: 'GitHub' } },
      pullRequests: { 'github.com/acme/app/pull/19002': { state: 'open' as const, review: 'approved' as const, checks: 'passing' as const } },
      held: [
        { session: 'o1', label: 'switchboard · ad-hoc · adhoc 9 9273f594-1111', workItemId: null, key: 'adhoc 9', nativeSessionId: '9273f594-1111', cwd: 'D:/scratch', state: 'live', idleSince: T0 - 3 * 60_000, memoryBytes: 52_428_800, clients: 0, exitedAt: null, exitCode: null, orphan: true },
        { session: 'bbbb2222', label: 'switchboard · dev:fix · gh 105 bbbb2222-native', workItemId: store.sessions.session('bbbb2222')!.workItemId, key: 'gh 105', nativeSessionId: 'bbbb2222-native', cwd: 'D:/git/app/.worktrees/105', state: 'waiting', idleSince: T0 - 125 * 60_000, memoryBytes: 314_572_800, clients: 1, exitedAt: null, exitCode: null, orphan: false },
      ],
      now: T0,
    };
    const snapshot = store.readTransaction(() => buildSnapshot(store, read, BUILT_IN_PROVIDERS));
    const list = listView(snapshot, T0, WINDOWS, LINK_KINDS, WORK_ACTIONS);
    const found = new DoneSearch(BUILT_IN_PROVIDERS, LINK_KINDS, WORK_ACTIONS).search(store, snapshot, read, 'badge', T0 - 60 * DAY, WINDOWS);
    const recorded = {
      groups: pageList(list, snapshot, (one) => (one.id === 1 ? 2 : 0)),
      header: pageHeader(list, []),
      notices: list.notices,
      info: list.info,
      held: list.held ?? null,
      cards: boardTicketsOf(snapshot),
      search: { rows: found.rows.map((row) => pageRow(row, Number(/^item:(\d+)$/.exec(row.key)?.[1]))), more: found.more },
    };

    store.close();
    await expect(`${JSON.stringify(recorded, null, 2)}\n`).toMatchFileSnapshot('./fixtures/read-model.json');
  });
});
