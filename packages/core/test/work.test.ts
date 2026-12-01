import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { StoredRow } from '../src/columns.js';
import { MIGRATIONS } from '../src/store.js';
import { decodeTicket, WorkQueries } from '../src/work.js';
import type { ChangeLog, LoggedColumns, NewTicket } from '../src/work.js';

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
  scopeAt: 4,
  snoozedUntil: null,
  adhocKey: null,
  handledAssignmentKey: null,
  snoozeComment: null,
  blockers: '[{"url":"https://example.com/acme/app/6","ref":"#6","title":"Blocker"}]',
  repo: 'acme/app',
  hostWindow: null,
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
  scopeAt: 4,
  lastPolledAt: 5,
  repoRoot: '',
  repo: 'acme/app',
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

  it('refuse a ticket row whose column has the wrong type, naming the column', () => {
    expect(() => decodeTicket({ ...TICKET_ROW, title: null })).toThrow("A tickets row's title is not text.");
    expect(() => decodeTicket({ ...TICKET_ROW, sourceId: 3 })).toThrow("A tickets row's sourceId is not text.");
    expect(() => decodeTicket({ ...TICKET_ROW, lastPolledAt: '5' })).toThrow("A tickets row's lastPolledAt is not a number.");
    expect(() => decodeTicket({ ...TICKET_ROW, assigned: 2 })).toThrow("A tickets row's assigned is not 0 or 1.");
    expect(() => decodeTicket({ ...TICKET_ROW, pool: true })).toThrow("A tickets row's pool is not 0 or 1.");
    expect(() => decodeTicket({ ...TICKET_ROW, blockers: '[{"url":1}]' })).toThrow("A tickets row's blockers is not a JSON list of blockers.");
    expect(() => decodeTicket({ ...TICKET_ROW, blockers: '[' })).toThrow("A tickets row's blockers is not a JSON list of blockers.");
    expect(() => decodeTicket({ ...TICKET_ROW, hostWindow: undefined })).toThrow("A tickets row's hostWindow is not text.");
  });
});

/** A log that records each write it is given, logging while `on` is set. */
function recordingLog(): ChangeLog & { on: boolean; writes: Array<{ table: string; op: string; before: StoredRow | null; after: StoredRow | null; columns: LoggedColumns }> } {
  const log = {
    on: true,
    writes: [] as Array<{ table: string; op: string; before: StoredRow | null; after: StoredRow | null; columns: LoggedColumns }>,
    logging: () => log.on,
    write: (table: string, columns: LoggedColumns, op: string, before: StoredRow | null, after: StoredRow | null) => {
      log.writes.push({ table, op, before, after, columns });
    },
  };

  return log;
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
    const work = new WorkQueries(db, recordingLog());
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
    expect(work.homeRepos()).toEqual({ acme: 'acme/app' });
  });

  it('logs each ticket write with its stored row and the columns that read it, and an update only while logging', () => {
    const log = recordingLog();
    const work = new WorkQueries(db, log);
    const ticket = work.insertTicket(NEW_TICKET);

    expect(log.writes).toHaveLength(1);
    expect(log.writes[0]).toMatchObject({ table: 'tickets', op: 'insert', before: null, after: { id: ticket.id, assigned: 1, blockers: '[]' } });
    expect(log.writes[0]!.columns['assigned']!.read(1, 'tickets', 'assigned')).toBe(true);

    work.updateTicket(ticket.id, { assigned: false });
    expect(log.writes[1]).toMatchObject({ table: 'tickets', op: 'update', before: { assigned: 1 }, after: { assigned: 0 } });

    log.on = false;
    work.updateTicket(ticket.id, { assigned: true });
    expect(log.writes).toHaveLength(2);
    expect(work.ticket(ticket.id)!.assigned).toBe(true);
  });

  it('refuses an update of a ticket that is not stored, and a field the table has no column for', () => {
    const work = new WorkQueries(db, recordingLog());

    expect(() => work.updateTicket(9, { title: 'Gone' })).toThrow('No tickets row with id 9.');
    expect(() => work.updateTicket(9, { colour: 'red' } as Partial<NewTicket>)).toThrow('The tickets table has no column colour.');
  });

  it('fails reading a stored ticket that does not hold one, rather than returning it', () => {
    const work = new WorkQueries(db, recordingLog());
    const ticket = work.insertTicket(NEW_TICKET);

    db.exec('UPDATE tickets SET assigned = 2');
    expect(() => work.ticket(ticket.id)).toThrow("A tickets row's assigned is not 0 or 1.");
    expect(() => work.tickets('acme')).toThrow("A tickets row's assigned is not 0 or 1.");
  });
});
