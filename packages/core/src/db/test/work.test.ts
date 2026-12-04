import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { StoredRow } from '../columns.js';
import { MIGRATIONS } from '../store.js';
import { decodeApproval, decodeComment, decodeDoneSearchEntry, decodeLink, decodePaste, decodeTicket, decodeTriage, decodeWorkItem, decodeWorktree, WorkQueries } from '../work.js';
import type { NewTicket, NewWorkItem } from '../../transitions/domain.js';
import type { Change, ChangeRecorder } from '../changes.js';
import type { ApprovalState } from '../../model.js';

const TICKET_ROW = {
  id: 1,
  source: 'acme',
  sourceKey: '7',
  sourceId: null,
  title: 'Fix the app',
  url: 'https://example.com/acme/app/7',
  assigned: 1,
  lastPolledAt: 5,
  repoRoot: '',
  pool: 0,
  sortAt: null,
  snoozed: 0,
  ref: '#7',
  number: '7',
  arrivedAt: 4,
  snoozedUntil: null,
  adhocKey: null,
  handledAssignmentKey: null,
  snoozeComment: null,
  blockers: '[{"url":"https://example.com/acme/app/6","ref":"#6","title":"Blocker"}]',
  repo: 'acme/app',
};

const NEW_TICKET: NewTicket = {
  source: 'acme',
  sourceKey: '7',
  ref: '#7',
  sourceId: null,
  title: 'Fix the app',
  url: 'https://example.com/acme/app/7',
  assigned: true,
  pool: false,
  snoozed: false,
  snoozedUntil: null,
  sortAt: null,
  arrivedAt: 4,
  lastPolledAt: 5,
  repoRoot: '',
  repo: 'acme/app',
};

const WORK_ITEM_ROW = {
  id: 3,
  ticketId: 1,
  playbook: 'dev:fix',
  status: 'done',
  taskPrompt: null,
  warning: null,
  error: null,
  unassignedAt: null,
  queuedAt: null,
  createdAt: 10,
  doneAt: 20,
  doneReason: 'session',
  statusAt: 20,
  runStartedAt: 11,
  arrivedAt: 4,
  parentId: null,
  readyAt: 15,
  orderAt: null,
  guidance: null,
  reportedPrompt: null,
  provider: null,
  interactive: 0,
  titleOrigin: null,
  lastProviderName: null,
  model: null,
};

const NEW_WORK_ITEM: NewWorkItem = {
  ticketId: 1,
  playbook: 'dev:fix',
  status: 'unstarted',
  taskPrompt: null,
  guidance: null,
  reportedPrompt: null,
  warning: null,
  error: null,
  unassignedAt: null,
  queuedAt: null,
  createdAt: 10,
  statusAt: 10,
  runStartedAt: null,
  readyAt: null,
  orderAt: null,
  arrivedAt: null,
  doneAt: null,
  doneReason: null,
  parentId: null,
};

const TRIAGE_ROW = {
  id: 4,
  ticketId: 1,
  workItemId: null,
  context: 'The ticket text.',
  playbook: 'dev:fix',
  model: null,
  startedAt: 10,
  endedAt: 12,
  error: null,
  immediacy: 'URGENT',
  severity: null,
  focus: 'https://example.com/acme/app/7',
};

const DONE_SEARCH_ROW = {
  id: 3,
  playbook: 'dev:fix',
  parentId: null,
  prompted: 1,
  interactive: 0,
  first: 1,
  title: 'Fix the app',
  source: 'acme',
  sourceKey: '7',
  sourceId: null,
  adhocKey: null,
  branch: 'fix-7',
  links: '["https://example.com/acme/app/pull/8"]',
};

describe('work row decoders', () => {
  it('read a ticket with its flags and blockers', () => {
    expect(decodeTicket(TICKET_ROW)).toEqual({
      ...TICKET_ROW,
      assigned: true,
      pool: false,
      snoozed: false,
      blockers: [{ url: 'https://example.com/acme/app/6', ref: '#6', title: 'Blocker' }],
    });
  });

  it('read a work item with its flags', () => {
    expect(decodeWorkItem(WORK_ITEM_ROW)).toEqual({ ...WORK_ITEM_ROW, interactive: false });
  });

  it('read a triage', () => {
    expect(decodeTriage(TRIAGE_ROW)).toEqual(TRIAGE_ROW);
  });

  it('refuse a triage row whose column has the wrong type, naming the column', () => {
    expect(() => decodeTriage({ ...TRIAGE_ROW, startedAt: null })).toThrow("A triages row's startedAt is not a number.");
    expect(() => decodeTriage({ ...TRIAGE_ROW, workItemId: '3' })).toThrow("A triages row's workItemId is not a number.");
    expect(() => decodeTriage({ ...TRIAGE_ROW, immediacy: 2 })).toThrow("A triages row's immediacy is not text.");
  });

  it('read a linked worktree, and refuse one whose column has the wrong type, naming the column', () => {
    const row = { id: 2, ticketId: 1, path: 'D:/acme/app-7', branch: null, linkedBy: 'convention' };

    expect(decodeWorktree(row)).toEqual(row);
    expect(() => decodeWorktree({ ...row, path: null })).toThrow("A worktrees row's path is not text.");
    expect(() => decodeWorktree({ ...row, branch: 5 })).toThrow("A worktrees row's branch is not text.");
  });

  it('read a link, and refuse one whose column has the wrong type, naming the column', () => {
    const row = { id: 5, ticketId: 1, label: 'PR', target: 'https://example.com/acme/app/pull/8', reportedAt: 9, mentioned: 1 };

    expect(decodeLink(row)).toEqual({ ...row, mentioned: true });
    expect(() => decodeLink({ ...row, target: null })).toThrow("A links row's target is not text.");
    expect(() => decodeLink({ ...row, mentioned: '1' })).toThrow("A links row's mentioned is not 0 or 1.");
  });

  it('read a paste, and refuse one whose column has the wrong type, naming the column', () => {
    const row = { id: 6, workItemId: 3, label: 'Customer reply', file: 'D:/acme/reply.md', reportedAt: 9 };

    expect(decodePaste(row)).toEqual(row);
    expect(() => decodePaste({ ...row, file: 1 })).toThrow("A pastes row's file is not text.");
    expect(() => decodePaste({ ...row, reportedAt: null })).toThrow("A pastes row's reportedAt is not a number.");
  });

  it('read a comment, and refuse one whose column has the wrong type, naming the column', () => {
    const row = { id: 7, workItemId: 3, at: 9, text: 'Ask Ada first.' };

    expect(decodeComment(row)).toEqual(row);
    expect(() => decodeComment({ ...row, text: null })).toThrow("A comments row's text is not text.");
    expect(() => decodeComment({ ...row, at: '9' })).toThrow("A comments row's at is not a number.");
  });

  it('read an approval with its state, and refuse one whose column has the wrong type, naming the column', () => {
    const row = { workItemId: 3, prompt: '/publish', summary: null, draft: 'D:/acme/reply.md', state: 'pending' };

    expect(decodeApproval(row)).toEqual(row);
    expect(() => decodeApproval({ ...row, prompt: null })).toThrow("An approvals row's prompt is not text.");
    expect(() => decodeApproval({ ...row, state: 1 })).toThrow("An approvals row's state is not text.");
    expect(() => decodeApproval({ ...row, state: 'held' })).toThrow('An approvals row\'s state "held" is not one of pending, kept, none.');
  });

  it('read a done search entry with its ticket and link targets', () => {
    expect(decodeDoneSearchEntry(DONE_SEARCH_ROW)).toEqual({
      id: 3,
      playbook: 'dev:fix',
      parentId: null,
      prompted: true,
      interactive: false,
      first: true,
      ticket: { title: 'Fix the app', source: 'acme', sourceKey: '7', sourceId: null, adhocKey: null },
      branch: 'fix-7',
      links: ['https://example.com/acme/app/pull/8'],
    });
  });

  it('refuse a work item or done search row whose column has the wrong type, naming the column', () => {
    expect(() => decodeWorkItem({ ...WORK_ITEM_ROW, status: null })).toThrow("A workItems row's status is not text.");
    expect(() => decodeWorkItem({ ...WORK_ITEM_ROW, createdAt: null })).toThrow("A workItems row's createdAt is not a number.");
    expect(() => decodeWorkItem({ ...WORK_ITEM_ROW, interactive: null })).toThrow("A workItems row's interactive is not 0 or 1.");
    expect(() => decodeWorkItem({ ...WORK_ITEM_ROW, doneReason: 1 })).toThrow("A workItems row's doneReason is not text.");
    expect(() => decodeDoneSearchEntry({ ...DONE_SEARCH_ROW, title: null })).toThrow("A tickets row's title is not text.");
    expect(() => decodeDoneSearchEntry({ ...DONE_SEARCH_ROW, links: '[1]' })).toThrow("A links row's links is not a JSON list of text.");
  });

  it('refuse a ticket row whose column has the wrong type, naming the column', () => {
    expect(() => decodeTicket({ ...TICKET_ROW, title: null })).toThrow("A tickets row's title is not text.");
    expect(() => decodeTicket({ ...TICKET_ROW, sourceId: 3 })).toThrow("A tickets row's sourceId is not text.");
    expect(() => decodeTicket({ ...TICKET_ROW, lastPolledAt: '5' })).toThrow("A tickets row's lastPolledAt is not a number.");
    expect(() => decodeTicket({ ...TICKET_ROW, assigned: 2 })).toThrow("A tickets row's assigned is not 0 or 1.");
    expect(() => decodeTicket({ ...TICKET_ROW, pool: true })).toThrow("A tickets row's pool is not 0 or 1.");
    expect(() => decodeTicket({ ...TICKET_ROW, blockers: '[{"url":1}]' })).toThrow("A tickets row's blockers is not a JSON list of blockers.");
    expect(() => decodeTicket({ ...TICKET_ROW, blockers: '[' })).toThrow("A tickets row's blockers is not a JSON list of blockers.");
  });
});

/** A recorder that keeps each change it is given, recording while `on` is set. */
function recorder(): ChangeRecorder & { on: boolean; changes: Change[] } {
  const kept = {
    on: true,
    changes: [] as Change[],
    recording: () => kept.on,
    record: (changes: readonly Change[]) => {
      kept.changes.push(...changes);
    },
  };

  return kept;
}

describe('WorkQueries', () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = new DatabaseSync(':memory:');
    db.exec(MIGRATIONS.join(';'));
  });

  afterEach(() => {
    db.close();
  });

  it('keeps tickets in a database given only its connection and a log', () => {
    const work = new WorkQueries(db, recorder());
    const ticket = work.insertTicket(NEW_TICKET);

    work.insertTicket({ ...NEW_TICKET, sourceKey: '8', url: 'https://example.com/acme/app/8', assigned: false, pool: true, sortAt: 1 });
    work.updateTicket(ticket.id, { snoozed: true, snoozedUntil: 50, blockers: [{ url: 'https://example.com/acme/app/6', ref: '#6', title: 'Blocker' }] });

    expect(work.ticket(ticket.id)).toEqual({
      ...ticket,
      snoozed: true,
      snoozedUntil: 50,
      blockers: [{ url: 'https://example.com/acme/app/6', ref: '#6', title: 'Blocker' }],
    });
    expect(work.findTicket('acme', '8')).toMatchObject({ assigned: false, pool: true });
    expect(work.ticketByUrl('HTTPS://example.com/acme/app/8')).toMatchObject({ sourceKey: '8' });
    expect(work.ticketInScopeByUrl('https://example.com/acme/app/7')).toMatchObject({ sourceKey: '7' });
    expect(work.tickets('acme').map((one) => one.sourceKey)).toEqual(['7', '8']);
    expect(work.currentTickets('acme').map((one) => one.sourceKey)).toEqual(['7', '8']);
    expect(work.poolTickets().map((one) => one.sourceKey)).toEqual(['8']);
    expect(work.snoozedTickets(40).map((one) => one.sourceKey)).toEqual(['7']);
    expect(work.dueSnoozes(50).map((one) => one.sourceKey)).toEqual(['7']);
    expect(work.openRepos('acme')).toEqual(['acme/app']);
    expect(work.reposBySource()).toEqual({ acme: ['acme/app'] });
    expect(work.defaultRepositories()).toEqual({ acme: 'acme/app' });
  });

  it("finds a schedule's ticket by its name in its own stored source, and lists every ad-hoc key in use (PRD R6, R82, R83)", () => {
    const work = new WorkQueries(db, recorder());
    const schedule = work.insertTicket({ ...NEW_TICKET, source: 'schedule', sourceKey: 'nightly', url: '' });
    const moved = work.insertTicket({ ...NEW_TICKET, source: 'adhoc', sourceKey: '4', url: '' });

    work.insertTicket({ ...NEW_TICKET, source: 'adhoc', sourceKey: '3', url: '' });
    work.insertTicket({ ...NEW_TICKET, source: 'acme', sourceKey: 'nightly', url: 'https://example.com/acme/app/nightly' });
    work.updateTicket(moved.id, { source: 'acme', sourceKey: '9', adhocKey: '4' });

    expect(work.scheduleTicket('nightly')?.id).toBe(schedule.id);
    expect(work.scheduleTicket('3')).toBeNull();
    // A ticket report moved ad-hoc ticket 4 onto a source's ticket; its key stays in use.
    expect(work.adhocKeys().sort()).toEqual(['3', '4']);
  });

  it('keeps work items in a database given only its connection and a log', () => {
    const work = new WorkQueries(db, recorder());
    const ticket = work.insertTicket(NEW_TICKET);
    const parent = work.insertWorkItem({ ...NEW_WORK_ITEM, ticketId: ticket.id });
    const child = work.insertWorkItem({ ...NEW_WORK_ITEM, ticketId: ticket.id, parentId: parent.id, status: 'finished', readyAt: 12 });

    work.updateWorkItem(parent.id, { status: 'done', doneAt: 20, doneReason: 'session', taskPrompt: 'Fix it.' });
    db.prepare('INSERT INTO worktrees (ticketId, path, branch, linkedBy) VALUES (?, ?, ?, ?)').run(ticket.id, 'D:/acme/app-7', 'fix-7', 'report');

    expect(work.workItem(parent.id)).toEqual({ ...parent, status: 'done', doneAt: 20, doneReason: 'session', taskPrompt: 'Fix it.', provider: null, interactive: false, titleOrigin: null, lastProviderName: null, model: null });
    expect(work.workItem(99)).toBeNull();
    expect(work.workItemsForTicket(ticket.id).map((one) => one.id)).toEqual([parent.id, child.id]);
    expect(work.workItemsWithParent(parent.id).map((one) => one.id)).toEqual([child.id]);
    expect(work.readyWorkItems().map((one) => one.id)).toEqual([child.id]);
    expect(work.workItemsWithStatus('done').map((one) => one.id)).toEqual([parent.id]);
    expect(work.workItems(21).map((one) => one.id)).toEqual([child.id]);
    expect(work.workItems(20).map((one) => one.id)).toEqual([child.id, parent.id]);
    expect(work.doneSearchEntries(0, 100)).toEqual([
      { id: parent.id, playbook: 'dev:fix', parentId: null, prompted: true, interactive: false, first: true, ticket: { title: 'Fix the app', source: 'acme', sourceKey: '7', sourceId: null, adhocKey: null }, branch: 'fix-7', links: [] },
    ]);
  });

  it('keeps triages in a database given only its connection, and records their changes and deletion', () => {
    const log = recorder();
    const work = new WorkQueries(db, log);
    const ticket = work.insertTicket(NEW_TICKET);
    const item = work.insertWorkItem({ ...NEW_WORK_ITEM, ticketId: ticket.id });
    const base = { ticketId: ticket.id, context: null, playbook: null, model: null, endedAt: null, error: null, immediacy: null, severity: null, focus: null };
    const pool = work.insertTriage({ ...base, workItemId: null, startedAt: 5 });
    const attached = work.insertTriage({ ...base, workItemId: item.id, startedAt: 3 });

    expect(log.changes.slice(-2)).toEqual([
      { ticketId: ticket.id, workItemId: null, sessionId: null, type: 'triage-added', triageId: pool.id },
      { ticketId: ticket.id, workItemId: item.id, sessionId: null, type: 'triage-added', triageId: attached.id },
    ]);
    work.updateTriage(attached.id, { endedAt: 4, playbook: 'dev:fix', immediacy: 'URGENT' });
    expect(log.changes.at(-1)).toEqual({ ticketId: ticket.id, workItemId: item.id, sessionId: null, type: 'triage-chose', triageId: attached.id, playbook: 'dev:fix' });

    expect(work.triage(attached.id)).toEqual({ ...attached, endedAt: 4, playbook: 'dev:fix', immediacy: 'URGENT' });
    expect(work.triage(99)).toBeNull();
    expect(work.triagesFor(item.id).map((one) => one.id)).toEqual([attached.id]);
    expect(work.poolTriages(ticket.id).map((one) => one.id)).toEqual([pool.id]);
    expect(work.triagesForTicket(ticket.id).map((one) => one.id)).toEqual([attached.id, pool.id]);
    expect(work.runningTriages().map((one) => one.id)).toEqual([pool.id]);

    log.changes.length = 0;
    work.deleteTriage(pool.id);
    work.deleteTriage(pool.id);
    expect(work.triage(pool.id)).toBeNull();
    expect(log.changes).toEqual([{ ticketId: ticket.id, workItemId: null, sessionId: null, type: 'triage-discarded', triageId: pool.id }]);
  });

  it('links the worktree of a ticket in a database given only its connection, recording the first link as added and a relink as moved', () => {
    const log = recorder();
    const work = new WorkQueries(db, log);
    const ticket = work.insertTicket(NEW_TICKET);
    const item = work.insertWorkItem({ ...NEW_WORK_ITEM, ticketId: ticket.id });

    log.changes.length = 0;
    work.linkWorktree({ ticketId: ticket.id, path: 'D:/acme/app-7', branch: 'fix-7', linkedBy: 'convention' });
    work.linkWorktree({ ticketId: ticket.id, path: 'D:/acme/app-7b', branch: null, linkedBy: 'report' });

    expect(work.worktreeFor(ticket.id)).toEqual({ id: expect.any(Number), ticketId: ticket.id, path: 'D:/acme/app-7b', branch: null, linkedBy: 'report' });
    expect(work.worktreeFor(99)).toBeNull();
    const owner = { ticketId: ticket.id, workItemId: null, sessionId: null };

    expect(log.changes).toEqual([
      { ...owner, type: 'worktree-added', path: 'D:/acme/app-7', branch: 'fix-7' },
      { ...owner, type: 'worktree-moved', path: 'D:/acme/app-7b' },
      { ...owner, type: 'field', entity: 'worktree', field: 'branch', from: 'fix-7', to: null },
      { ...owner, type: 'field', entity: 'worktree', field: 'linkedBy', from: 'convention', to: 'report' },
    ]);
    expect(work.workItemAtWorktree('d:\\acme\\app-7b\\', 'win32')).toEqual({ id: item.id, title: 'Fix the app' });
    expect(work.workItemAtWorktree('D:/acme/app-7b/', 'linux')).toEqual({ id: item.id, title: 'Fix the app' });
    expect(work.workItemAtWorktree('d:/acme/app-7b', 'linux')).toBeNull();
  });

  it('keeps links in a database given only its connection: a repeated target replaces its label and stays unmentioned once reported', () => {
    const log = recorder();
    const work = new WorkQueries(db, log);
    const ticket = work.insertTicket(NEW_TICKET);
    const target = 'https://example.com/acme/app/pull/8';

    log.changes.length = 0;
    work.addLink({ ticketId: ticket.id, label: 'Mentioned', target, reportedAt: 1, mentioned: true });
    work.addLink({ ticketId: ticket.id, label: 'PR', target, reportedAt: 2, mentioned: false });
    work.addLink({ ticketId: ticket.id, label: 'PR again', target, reportedAt: 3, mentioned: true });
    work.addLink({ ticketId: ticket.id, label: 'Issue', target: 'https://example.com/acme/app/6', reportedAt: 4, mentioned: false });

    expect(work.linksFor(ticket.id)).toEqual([
      { id: expect.any(Number), ticketId: ticket.id, label: 'PR again', target, reportedAt: 3, mentioned: false },
      { id: expect.any(Number), ticketId: ticket.id, label: 'Issue', target: 'https://example.com/acme/app/6', reportedAt: 4, mentioned: false },
    ]);
    expect(log.changes.map((one) => [one.type, 'label' in one ? one.label : 'to' in one ? one.to : null])).toEqual([
      ['link-added', 'Mentioned'],
      ['link-renamed', 'PR'],
      ['field', false],
      ['link-renamed', 'PR again'],
      ['link-added', 'Issue'],
    ]);
  });

  it('keeps pastes in a database given only its connection: a repeated label replaces its file and keeps its place', () => {
    const log = recorder();
    const work = new WorkQueries(db, log);
    const ticket = work.insertTicket(NEW_TICKET);
    const item = work.insertWorkItem({ ...NEW_WORK_ITEM, ticketId: ticket.id });

    log.changes.length = 0;
    work.setPaste({ workItemId: item.id, label: 'Customer reply', file: 'D:/acme/reply-1.md', reportedAt: 1 });
    work.setPaste({ workItemId: item.id, label: 'Note', file: 'D:/acme/note.md', reportedAt: 2 });
    work.setPaste({ workItemId: item.id, label: 'Customer reply', file: 'D:/acme/reply-2.md', reportedAt: 3 });

    expect(work.pastesFor(item.id).map((one) => [one.label, one.file, one.reportedAt])).toEqual([
      ['Customer reply', 'D:/acme/reply-2.md', 3],
      ['Note', 'D:/acme/note.md', 2],
    ]);
    const owner = { ticketId: ticket.id, workItemId: item.id, sessionId: null };

    expect(log.changes).toEqual([
      { ...owner, type: 'paste-added', label: 'Customer reply' },
      { ...owner, type: 'paste-added', label: 'Note' },
      { ...owner, type: 'paste-replaced', file: 'D:/acme/reply-2.md' },
    ]);
  });

  it('keeps comments in a database given only its connection, oldest first and outside the log', () => {
    const log = recorder();
    const work = new WorkQueries(db, log);
    const ticket = work.insertTicket(NEW_TICKET);
    const item = work.insertWorkItem({ ...NEW_WORK_ITEM, ticketId: ticket.id });

    log.changes.length = 0;
    work.addComment({ workItemId: item.id, at: 5, text: 'Ask Ada first.' });
    work.addComment({ workItemId: item.id, at: 6, text: 'Ben agreed.' });

    expect(work.commentsFor(item.id)).toEqual([
      { id: expect.any(Number), workItemId: item.id, at: 5, text: 'Ask Ada first.' },
      { id: expect.any(Number), workItemId: item.id, at: 6, text: 'Ben agreed.' },
    ]);
    expect(work.commentsFor(99)).toEqual([]);
    expect(log.changes).toEqual([]);
  });

  it('keeps an approval per work item in a database given only its connection, a newer one replacing it, outside the log', () => {
    const log = recorder();
    const work = new WorkQueries(db, log);
    const ticket = work.insertTicket(NEW_TICKET);
    const item = work.insertWorkItem({ ...NEW_WORK_ITEM, ticketId: ticket.id });
    const other = work.insertWorkItem({ ...NEW_WORK_ITEM, ticketId: ticket.id });
    const approval = { workItemId: item.id, prompt: '/publish', summary: 'Post the reply', draft: 'D:/acme/reply.md', state: 'none' as const };

    log.changes.length = 0;
    work.setApproval(approval);
    work.setApprovalState(item.id, 'pending');
    expect(work.approval(item.id)).toEqual({ ...approval, state: 'pending' });

    work.setApproval({ ...approval, prompt: '/publish v2', summary: null, draft: null });
    expect(work.approval(item.id)).toEqual({ workItemId: item.id, prompt: '/publish v2', summary: null, draft: null, state: 'none' });
    // Setting the state of a work item without an approval changes nothing.
    work.setApprovalState(other.id, 'pending');
    expect(work.approval(other.id)).toBeNull();
    expect(() => work.setApproval({ ...approval, workItemId: 99 })).toThrow(/FOREIGN KEY/);
    // The states that stored the status are gone.
    for (const stale of ['gone', 'waiting', 'approved', 'idle']) {
      expect(() => work.setApprovalState(item.id, stale as ApprovalState)).toThrow(/CHECK constraint/);
    }
    expect(log.changes).toEqual([]);
  });

  it("reads the list's records of many work items and tickets at once, in ID order, and nothing of the others", () => {
    const work = new WorkQueries(db, recorder());
    const tickets = [1, 2, 3].map((n) => work.insertTicket({ ...NEW_TICKET, sourceKey: String(n), ref: `#${n}` }));
    const items = tickets.flatMap((ticket) => [work.insertWorkItem({ ...NEW_WORK_ITEM, ticketId: ticket.id }), work.insertWorkItem({ ...NEW_WORK_ITEM, ticketId: ticket.id })]);
    const base = { context: null, playbook: null, model: null, endedAt: null, error: null, immediacy: null, severity: null, focus: null, startedAt: 1 };

    const triages = tickets.map((ticket, index) => [work.insertTriage({ ...base, ticketId: ticket.id, workItemId: null }).id, work.insertTriage({ ...base, ticketId: ticket.id, workItemId: items[index * 2]!.id }).id]);

    for (const ticket of tickets) {
      work.linkWorktree({ ticketId: ticket.id, path: `D:/acme/app-${ticket.id}`, branch: null, linkedBy: 'report' });
      work.addLink({ ticketId: ticket.id, label: 'PR', target: `https://example.com/acme/app/pull/${ticket.id}`, reportedAt: 1, mentioned: false });
      work.addLink({ ticketId: ticket.id, label: 'Issue', target: `https://example.com/acme/app/${ticket.id}0`, reportedAt: 2, mentioned: true });
    }
    for (const item of items) {
      work.setPaste({ workItemId: item.id, label: 'Reply', file: `D:/acme/reply-${item.id}.md`, reportedAt: 1 });
      work.addComment({ workItemId: item.id, at: 2, text: `Note ${item.id}` });
      work.setApproval({ workItemId: item.id, prompt: `/publish ${item.id}`, summary: null, draft: null, state: 'none' });
    }

    // The first and last tickets, and a work item of each, asked for out of order.
    const [first, , last] = tickets.map((ticket) => ticket.id) as [number, number, number];
    const [a, b, , , e, f] = items.map((item) => item.id) as [number, number, number, number, number, number];
    const records = work.listRecords([f, a, 99], [last, first, 98]);

    expect(records.tickets.map((ticket) => [ticket.id, ticket.sourceKey])).toEqual([[first, '1'], [last, '3']]);
    expect(records.ticketItems.map((item) => [item.id, item.ticketId])).toEqual([[a, first], [b, first], [e, last], [f, last]]);
    expect(records.triages.map((triage) => [triage.id, triage.ticketId, triage.workItemId])).toEqual([
      [triages[0]![0], first, null],
      [triages[0]![1], first, a],
      [triages[2]![0], last, null],
      [triages[2]![1], last, e],
    ]);
    expect(records.worktrees.map((worktree) => worktree.path)).toEqual([`D:/acme/app-${first}`, `D:/acme/app-${last}`]);
    expect(records.links.map((link) => [link.ticketId, link.label, link.mentioned])).toEqual([[first, 'PR', false], [first, 'Issue', true], [last, 'PR', false], [last, 'Issue', true]]);
    expect(records.pastes.map((paste) => paste.file)).toEqual([`D:/acme/reply-${a}.md`, `D:/acme/reply-${f}.md`]);
    expect(records.approvals.map((approval) => approval.prompt)).toEqual([`/publish ${a}`, `/publish ${f}`]);
    expect(records.comments.map((comment) => comment.text)).toEqual([`Note ${a}`, `Note ${f}`]);
    // No IDs read nothing.
    expect(work.listRecords([], [])).toEqual({ tickets: [], ticketItems: [], triages: [], worktrees: [], links: [], pastes: [], approvals: [], comments: [] });
    expect(work.ticketsAmong([last, 98]).map((ticket) => ticket.id)).toEqual([last]);
    expect(work.workItemsAmong([e, 99, b]).map((item) => item.id)).toEqual([b, e]);
  });

  it('deletes a work item with its triages, pastes, comments and approval, leaving its children no parent, and nothing else of the ticket', () => {
    const log = recorder();
    const work = new WorkQueries(db, log);
    const ticket = work.insertTicket(NEW_TICKET);
    const item = work.insertWorkItem({ ...NEW_WORK_ITEM, ticketId: ticket.id });
    const child = work.insertWorkItem({ ...NEW_WORK_ITEM, ticketId: ticket.id, parentId: item.id });
    const base = { ticketId: ticket.id, context: null, playbook: null, model: null, startedAt: 1, endedAt: null, error: null, immediacy: null, severity: null, focus: null };

    work.insertTriage({ ...base, workItemId: item.id });
    const pool = work.insertTriage({ ...base, workItemId: null });
    work.setPaste({ workItemId: item.id, label: 'Customer reply', file: 'D:/acme/reply.md', reportedAt: 1 });
    work.addComment({ workItemId: item.id, at: 2, text: 'Ask Ada first.' });
    work.setApproval({ workItemId: item.id, prompt: '/publish', summary: null, draft: null, state: 'pending' });
    work.addLink({ ticketId: ticket.id, label: 'PR', target: 'https://example.com/acme/app/pull/8', reportedAt: 3, mentioned: false });
    log.changes.length = 0;

    work.deleteWorkItem(item.id);

    expect(work.workItem(item.id)).toBeNull();
    expect(work.workItem(child.id)!.parentId).toBeNull();
    expect(work.triagesFor(item.id)).toEqual([]);
    expect(work.pastesFor(item.id)).toEqual([]);
    expect(work.commentsFor(item.id)).toEqual([]);
    expect(work.approval(item.id)).toBeNull();
    expect(work.poolTriages(ticket.id).map((one) => one.id)).toEqual([pool.id]);
    expect(work.linksFor(ticket.id)).toHaveLength(1);
    expect(log.changes).toEqual([]);
  });

  it('deletes a bare ticket, and refuses one with a work item, triage, worktree, link or handled assignment, deleting nothing', () => {
    const work = new WorkQueries(db, recorder());
    const bare = work.insertTicket(NEW_TICKET);
    const handled = work.insertTicket({ ...NEW_TICKET, sourceKey: '8', handledAssignmentKey: 'a1' });
    const linked = work.insertTicket({ ...NEW_TICKET, sourceKey: '9' });

    work.addLink({ ticketId: linked.id, label: 'PR', target: 'https://example.com/acme/app/pull/8', reportedAt: 3, mentioned: false });

    expect(() => work.deleteBareTicket(handled.id)).toThrow(`Ticket ${handled.id} has a handled assignment.`);
    expect(() => work.deleteBareTicket(linked.id)).toThrow(`Ticket ${linked.id} has work items, triages, a worktree or links.`);
    expect(work.ticket(handled.id)).not.toBeNull();
    expect(work.ticket(linked.id)).not.toBeNull();
    work.deleteBareTicket(bare.id);
    expect(work.ticket(bare.id)).toBeNull();
  });

  it("records each ticket write's changes in its columns' order, and only while recording", () => {
    const log = recorder();
    const work = new WorkQueries(db, log);
    const ticket = work.insertTicket(NEW_TICKET);
    const owner = { ticketId: ticket.id, workItemId: null, sessionId: null };
    const blocker = { url: 'https://example.com/acme/app/5', ref: '#5', title: 'Counter' };

    expect(log.changes).toEqual([{ ...owner, type: 'ticket-added', assigned: true, pool: false, blockers: [] }]);

    work.updateTicket(ticket.id, { assigned: false, pool: true, title: 'Fix the app now', blockers: [blocker], snoozed: true, snoozedUntil: 50, url: 'https://example.com/acme/app/8', lastPolledAt: 6 });
    expect(log.changes.slice(1)).toEqual([
      { ...owner, type: 'title', from: 'Fix the app', to: 'Fix the app now' },
      { ...owner, type: 'field', entity: 'ticket', field: 'url', from: 'https://example.com/acme/app/7', to: 'https://example.com/acme/app/8' },
      { ...owner, type: 'assigned', assigned: false },
      { ...owner, type: 'pool', pool: true },
      { ...owner, type: 'snoozed', snoozed: true, until: 50 },
      { ...owner, type: 'blockers', from: [], to: [blocker] },
    ]);

    // The same blockers again, or a poll's time alone, change nothing History shows.
    work.updateTicket(ticket.id, { blockers: [{ ...blocker }], lastPolledAt: 7, sortAt: 8 });
    expect(log.changes).toHaveLength(7);

    log.on = false;
    work.updateTicket(ticket.id, { assigned: true });
    work.insertTicket({ ...NEW_TICKET, sourceKey: '8' });
    expect(log.changes).toHaveLength(7);
    expect(work.ticket(ticket.id)!.assigned).toBe(true);
  });

  it("records each work item write's changes, a done status with the reason the same write set", () => {
    const log = recorder();
    const work = new WorkQueries(db, log);
    const ticket = work.insertTicket(NEW_TICKET);
    const item = work.insertWorkItem({ ...NEW_WORK_ITEM, ticketId: ticket.id });
    const owner = { ticketId: ticket.id, workItemId: item.id, sessionId: null };

    work.updateWorkItem(item.id, { status: 'failed', error: 'Bad', statusAt: 11 });
    work.updateWorkItem(item.id, { status: 'done', doneReason: 'operator', doneAt: 12, error: null, titleOrigin: 'generated' });
    work.updateWorkItem(item.id, { status: 'unstarted', taskPrompt: 'Fix it', unassignedAt: 13, playbook: 'dev:other', orderAt: 3 });
    work.updateWorkItem(item.id, { status: 'done' });

    expect(log.changes.slice(1)).toEqual([
      { ...owner, type: 'work-item-added', status: 'unstarted', playbook: 'dev:fix' },
      { ...owner, type: 'status', from: 'unstarted', to: 'failed', doneReason: null },
      { ...owner, type: 'error', error: 'Bad' },
      { ...owner, type: 'status', from: 'failed', to: 'done', doneReason: 'operator' },
      { ...owner, type: 'error', error: null },
      { ...owner, type: 'field', entity: 'workItem', field: 'titleOrigin', from: null, to: 'generated' },
      { ...owner, type: 'playbook', from: 'dev:fix', to: 'dev:other' },
      { ...owner, type: 'status', from: 'done', to: 'unstarted', doneReason: null },
      { ...owner, type: 'task-prompt', written: true },
      { ...owner, type: 'unassigned', unassigned: true },
      { ...owner, type: 'status', from: 'unstarted', to: 'done', doneReason: null },
    ]);
  });

  it('refuses an update of a ticket that is not stored, and a field the table has no column for', () => {
    const work = new WorkQueries(db, recorder());

    expect(() => work.updateTicket(9, { title: 'Gone' })).toThrow('No tickets row with id 9.');
    expect(() => work.updateTicket(9, { colour: 'red' } as Partial<NewTicket>)).toThrow('The tickets table has no column colour.');
  });

  it('refuses an update of a work item that is not stored, and fails reading a stored work item that does not hold one', () => {
    const work = new WorkQueries(db, recorder());
    const ticket = work.insertTicket(NEW_TICKET);
    const item = work.insertWorkItem({ ...NEW_WORK_ITEM, ticketId: ticket.id });

    expect(() => work.updateWorkItem(99, { status: 'done' })).toThrow('No workItems row with id 99.');
    db.exec('UPDATE workItems SET interactive = 5');
    expect(() => work.workItem(item.id)).toThrow("A workItems row's interactive is not 0 or 1.");
    expect(() => work.workItemsForTicket(ticket.id)).toThrow("A workItems row's interactive is not 0 or 1.");
  });

  it('fails reading a stored ticket that does not hold one, rather than returning it', () => {
    const work = new WorkQueries(db, recorder());
    const ticket = work.insertTicket(NEW_TICKET);

    db.exec('UPDATE tickets SET assigned = 2');
    expect(() => work.ticket(ticket.id)).toThrow("A tickets row's assigned is not 0 or 1.");
    expect(() => work.tickets('acme')).toThrow("A tickets row's assigned is not 0 or 1.");
  });

  it.each([
    ['workItems', 'status'],
    ['workItems', 'doneReason'],
    ['workItems', 'titleOrigin'],
    ['triages', 'immediacy'],
    ['triages', 'severity'],
    ['worktrees', 'linkedBy'],
    ['approvals', 'state'],
  ])('fails reading a %s row whose %s holds a value outside its type, naming the value', (table, column) => {
    const work = new WorkQueries(db, recorder());
    const ticket = work.insertTicket(NEW_TICKET);
    const item = work.insertWorkItem({ ...NEW_WORK_ITEM, ticketId: ticket.id });
    const triage = work.insertTriage({ ticketId: ticket.id, workItemId: item.id, context: null, playbook: null, model: null, startedAt: 3, endedAt: null, error: null, immediacy: null, severity: null, focus: null });

    work.linkWorktree({ ticketId: ticket.id, path: 'D:/acme/app-7', branch: null, linkedBy: 'report' });
    work.setApproval({ workItemId: item.id, prompt: '/publish', summary: null, draft: null, state: 'none' });
    // The approvals table's CHECK constraint refuses the value, as it would not in a database written another way.
    db.exec(`PRAGMA ignore_check_constraints = ON; UPDATE ${table} SET ${column} = 'paused'`);

    const reads = {
      workItems: () => work.workItem(item.id),
      triages: () => work.triage(triage.id),
      worktrees: () => work.worktreeFor(ticket.id),
      approvals: () => work.approval(item.id),
    } as Record<string, () => unknown>;

    expect(reads[table]!).toThrow(`row's ${column} "paused" is not one of `);
  });
});
