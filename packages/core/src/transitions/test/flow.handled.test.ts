import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MIGRATIONS, Store } from '../../db/store.js';
import type { TicketHistory } from '../../db/store.js';
import { Harness, issue, MINUTE } from './flowHarness.js';
import { legacyDb, withoutApprovalRecords, loggedHistory } from '../../db/test/legacyDb.js';
import { migrated } from '../../db/test/migrated.js';

function setup() {
  const h = new Harness();
  const action = h.act({ type: 'adhoc', prompt: 'Publish the prepared fix', repoRoot: 'D:/repo', start: true })[0];
  const sessionId = h.started(action);
  const event = { type: 'handled' as const, sessionId, source: 'github', sourceKey: '7', ref: '#7', repo: '', title: 'Fix', url: 'https://github.com/acme/widgets/issues/7', key: 'issue:assignment-1', release: false, assigned: true };
  return { h, event };
}

describe('handled assignments', () => {
  it('registers before publication, survives status changes and starts normal work on a between-poll reassignment', () => {
    const { h, event } = setup();
    expect(h.send(event).refused).toBeNull();
    const ticket = h.store.work.findTicket('github', '7')!;
    expect(h.poll()).toEqual([]);
    expect(h.poll(issue('7'))).toEqual([]);
    expect(h.store.work.workItemsForTicket(ticket.id)).toEqual([]);
    expect(h.poll(issue('7', false))).toEqual([]);
    expect(h.store.work.ticket(ticket.id)?.handledAssignmentKey).toBe(event.key);
    h.poll(issue('7'));
    const returned = h.act({ type: 'poll', source: 'github', tickets: [issue('7')], assignments: [{ ticketId: ticket.id, expectedKey: event.key, key: 'issue:assignment-2' }] });
    expect(returned.map((action) => action.type)).toEqual(['triage']);
    expect(h.store.work.ticket(ticket.id)?.handledAssignmentKey).toBeNull();
    expect(h.store.handled.ended(ticket.id, event.key)).toBe(true);
    expect(h.send(event).refused).toContain('already released');
    expect(h.send({ ...event, key: 'issue:assignment-2' }).refused).toContain('earlier assignment');
  });

  it('clears on actual unassignment while the reporting work is open', () => {
    const { h, event } = setup();
    h.act(event);
    const ticket = h.store.work.findTicket('github', '7')!;
    h.act({ type: 'poll', source: 'github', tickets: [], assignments: [{ ticketId: ticket.id, expectedKey: event.key, key: null }] });
    expect(h.store.work.ticket(ticket.id)?.handledAssignmentKey).toBeNull();
    expect(h.poll(issue('7')).map((action) => action.type)).toEqual(['triage']);
  });

  it('ends when the reporting work item is done and triages the assigned ticket with the registration as earlier work', () => {
    const { h, event } = setup();
    h.act(event);
    h.poll(issue('7'));
    const ticket = h.store.work.findTicket('github', '7')!;
    const registeredAt = h.now;
    h.now += 30 * MINUTE;
    const actions = h.act({ type: 'mark-done', workItemId: h.store.sessions.session(event.sessionId)!.workItemId });
    expect(actions).toEqual([expect.objectContaining({ type: 'triage', handled: { at: registeredAt, playbook: null } })]);
    expect(h.store.work.ticket(ticket.id)?.handledAssignmentKey).toBeNull();
    expect(h.store.handled.ended(ticket.id, event.key)).toBe(true);
    expect(h.store.ticketHistory(ticket.id)!.events.at(-1)?.changes.flat()).toContainEqual(expect.objectContaining({ ticketId: ticket.id, type: 'handled', key: null, ended: true }));
    expect(h.send(event).refused).toContain('open work item');
  });

  it('ends without work for an unassigned ticket, which gets work when assigned', () => {
    const { h, event } = setup();
    h.act(event);
    const ticket = h.store.work.findTicket('github', '7')!;
    expect(h.act({ type: 'mark-done', workItemId: h.store.sessions.session(event.sessionId)!.workItemId })).toEqual([]);
    expect(h.store.work.ticket(ticket.id)?.handledAssignmentKey).toBeNull();
    expect(h.store.work.workItemsForTicket(ticket.id)).toEqual([]);
    expect(h.poll(issue('7')).map((action) => action.type)).toEqual(['triage']);
  });

  it('ends when the reporting work item is deleted, keeping its playbook as earlier work and the target audit', () => {
    const { h, event } = setup();
    const reporter = h.store.sessions.session(event.sessionId)!.workItemId;
    h.store.work.updateWorkItem(reporter, { playbook: 'support:defect' });
    const registeredAt = h.now;
    h.act(event);
    h.poll(issue('7'));
    const ticket = h.store.work.findTicket('github', '7')!;
    h.now += 30 * MINUTE;
    const actions = h.act({ type: 'delete', workItemId: reporter });
    expect(h.store.work.workItem(reporter)).toBeNull();
    expect(actions.filter((action) => action.type === 'triage')).toEqual([expect.objectContaining({ handled: { at: registeredAt, playbook: 'support:defect' } })]);
    expect(h.store.work.ticket(ticket.id)?.handledAssignmentKey).toBeNull();
    const history = h.store.ticketHistory(ticket.id)!;
    expect(history.events.some((entry) => entry.type === 'handled' && entry.fact?.type === 'handled-reported')).toBe(true);
  });

  it('ends on the next event for a reporter deleted without a flow event', () => {
    const { h, event } = setup();
    h.act(event);
    h.poll(issue('7'));
    const ticket = h.store.work.findTicket('github', '7')!;
    h.store.deleteWorkItem(h.store.sessions.session(event.sessionId)!.workItemId);
    expect(h.store.work.ticket(ticket.id)?.handledAssignmentKey).toBe(event.key);
    expect(h.act({ type: 'tick' }).map((action) => action.type)).toEqual(['triage']);
    expect(h.store.work.ticket(ticket.id)?.handledAssignmentKey).toBeNull();
  });

  it('keeps the assignment handled while the reporting work item is open', () => {
    const { h, event } = setup();
    h.act(event);
    h.poll(issue('7'));
    h.act({ type: 'tick' });
    expect(h.store.work.findTicket('github', '7')?.handledAssignmentKey).toBe(event.key);
  });

  it('releases only the named key and retries do not restore a released registration', () => {
    const { h, event } = setup();
    h.act(event);
    h.act(event);
    h.poll(issue('7'));
    expect(h.send({ ...event, release: true, key: 'wrong' }).refused).toContain('changed');
    const result = h.send({ ...event, release: true });
    expect(result.refused).toBeNull();
    expect(result.actions.map((action) => action.type)).toEqual(['triage']);
    expect(h.send({ ...event, release: true }).refused).toBeNull();
    expect(h.send(event).refused).toContain('already released');
  });

  it('removes unstarted duplicate work and ignores its late triage result', () => {
    const { h, event } = setup();
    const action = h.poll(issue('7'))[0];
    expect(action?.type).toBe('triage');
    h.act(event);
    expect(h.triaged(action, 'dev:develop')).toEqual([]);
    expect(h.store.work.workItemsForTicket(h.store.work.findTicket('github', '7')!.id)).toEqual([]);
  });

  it('refuses registration once a duplicate session start has been emitted', () => {
    const { h, event } = setup();
    const triage = h.poll(issue('7'))[0];
    const starts = h.triaged(triage, 'dev:develop');
    expect(starts[0]?.type).toBe('start-session');
    expect(h.send(event).refused).toContain('already has started work');
    expect(h.store.work.findTicket('github', '7')?.handledAssignmentKey).toBeNull();
  });

  it('refuses adoption and direct deletion of a handled target', () => {
    const { h, event } = setup();
    h.act(event);
    const ticket = h.store.work.findTicket('github', '7')!;
    expect(h.send({ type: 'ticket', sessionId: event.sessionId, source: 'github', sourceKey: '7', ref: '#7', repo: '', title: 'Fix', url: ticket.url, playbook: null }).refused).toContain('already has');
    expect(() => h.store.deleteBareTicket(ticket.id)).toThrow('handled assignment');
  });

  it('rejects unknown, finished and own-ticket registrations', () => {
    const { h, event } = setup();
    expect(h.send({ ...event, sessionId: 'missing' }).refused).toContain('Unknown session');
    const origin = h.store.work.workItem(h.store.sessions.session(event.sessionId)!.workItemId)!;
    const ticket = h.store.work.ticket(origin.ticketId)!;
    expect(h.send({ ...event, source: ticket.source, sourceKey: ticket.sourceKey }).refused).toContain('already works');
    h.act({ type: 'mark-done', workItemId: origin.id });
    expect(h.send(event).refused).toContain('open work item');
  });

  it('retains separate clearing reasons when one poll sees unassignment and reassignment', () => {
    const { h, event } = setup();
    h.act(event);
    h.act({ ...event, sourceKey: '8', ref: '#8', repo: '', url: event.url.replace('/7', '/8') });
    const first = h.store.work.findTicket('github', '7')!;
    const second = h.store.work.findTicket('github', '8')!;
    h.act({ type: 'poll', source: 'github', tickets: [], assignments: [
      { ticketId: first.id, expectedKey: event.key, key: null },
      { ticketId: second.id, expectedKey: event.key, key: 'next' },
    ] });
    expect(h.store.ticketHistory(first.id)!.events.at(-1)?.fact).toEqual({ type: 'handled-released', released: [
      { ticketId: first.id, reason: 'unassigned' }, { ticketId: second.id, reason: 'reassigned' },
    ] });
  });

  it('registers, releases, ends and gives earlier work from the registrations History logged, after migration and a restart', () => {
    const dir = mkdtempSync(join(tmpdir(), 'switchboard-handled-'));
    const stores: Store[] = [];
    const open = (path: string) => {
      const store = Store.open(path);
      stores.push(store);
      return store;
    };

    try {
      const path = join(dir, 'old.db');

      migrated.write(path);

      const before = new Harness({ store: open(path) });
      const sessionId = before.started(before.act({ type: 'adhoc', prompt: 'Publish the prepared fix', repoRoot: 'D:/repo', start: true })[0]);
      const reporter = before.store.sessions.session(sessionId)!.workItemId;
      before.store.work.updateWorkItem(reporter, { playbook: 'support:defect' });
      const event = { type: 'handled' as const, sessionId, source: 'github', sourceKey: '7', ref: '#7', repo: '', title: 'Fix', url: 'https://github.com/acme/app/issues/7', key: 'issue:assignment-1', release: false, assigned: true };
      const released = { ...event, sourceKey: '8', ref: '#8', url: 'https://github.com/acme/app/issues/8', key: 'issue:assignment-8' };
      const unassigned = { ...event, sourceKey: '9', ref: '#9', url: 'https://github.com/acme/app/issues/9', key: 'issue:assignment-9' };
      const registeredAt = before.now;

      expect([event, released, unassigned].map((one) => before.send(one).refused)).toEqual([null, null, null]);
      before.poll(issue('7'));
      before.now += MINUTE;
      expect(before.send({ ...released, release: true, assigned: false }).refused).toBeNull();
      const [open7, released8, unassigned9] = ['7', '8', '9'].map((key) => before.store.work.findTicket('github', key)!.id);
      before.act({ type: 'poll', source: 'github', tickets: [issue('7')], assignments: [{ ticketId: unassigned9!, expectedKey: unassigned.key, key: null }] });
      const history = [open7, released8].map((id) => before.store.ticketHistory(id!));
      before.store.close();

      // The schema before the table, holding what History logged; the last registration as logged before its work item was.
      const raw = legacyDb(path);
      withoutApprovalRecords(raw);
      // An earlier server kept each registration in its event's detail, which the table's migration reads.
      raw.exec(
        "UPDATE events SET detail = (SELECT json_object('key', h.key, 'reportedBySessionId', h.sessionId, 'reportedByWorkItemId', h.workItemId, 'reportedByPlaybook', h.playbook) FROM handledAssignments h WHERE h.ticketId IN (SELECT ticketId FROM changes WHERE eventId = events.id)) WHERE type = 'handled' AND json_extract(fact, '$.release') = 0",
      );
      raw.exec(`DROP TABLE handledAssignments; PRAGMA user_version = ${MIGRATIONS.findIndex((migration) => migration.includes('CREATE TABLE handledAssignments'))}`);
      raw.exec(`UPDATE events SET detail = json_remove(detail, '$.reportedByWorkItemId', '$.reportedByPlaybook') WHERE type = 'handled' AND json_extract(detail, '$.key') = '${unassigned.key}'`);
      raw.close();

      const after = new Harness({ store: open(path) });
      after.now = registeredAt + 30 * MINUTE;

      // History reads the same, but for the registrations' detail written above.
      const withoutDetail = (one: TicketHistory) => ({ ...one, events: one.events.map((entry) => ({ ...entry, detail: null })) });

      expect([open7, released8].map((id) => withoutDetail(after.store.ticketHistory(id!)!))).toEqual(history.map((one) => withoutDetail(loggedHistory(one!))));

      expect([open7, released8, unassigned9].map((id) => after.store.handled.registrations(id!))).toEqual([
        [{ ticketId: open7, key: event.key, at: registeredAt, sessionId, workItemId: reporter, playbook: 'support:defect' }],
        [{ ticketId: released8, key: released.key, at: registeredAt, sessionId, workItemId: reporter, playbook: 'support:defect' }],
        [{ ticketId: unassigned9, key: unassigned.key, at: registeredAt, sessionId, workItemId: null, playbook: null }],
      ]);
      expect(after.send({ ...event, key: 'issue:assignment-2' }).refused).toContain('earlier assignment');
      expect(after.send({ ...released, release: true, assigned: false }).refused).toBeNull();
      expect(after.send(released).refused).toContain('already released');
      expect(after.send(unassigned).refused).toContain('already released');
      expect(after.store.work.ticket(open7!)?.handledAssignmentKey).toBe(event.key);

      // Restarted again on the migrated database, the reporter's end ends the handling and triages the ticket with it as earlier work.
      after.store.close();
      const restarted = new Harness({ store: open(path) });
      restarted.now = after.now;

      expect(restarted.act({ type: 'mark-done', workItemId: reporter })).toEqual([expect.objectContaining({ type: 'triage', handled: { at: registeredAt, playbook: 'support:defect' } })]);
      expect(restarted.store.work.ticket(open7!)?.handledAssignmentKey).toBeNull();
      expect(restarted.store.handled.ended(open7!, event.key)).toBe(true);
    } finally {
      for (const store of stores) {
        try {
          store.close();
        } catch {
          // Already closed.
        }
      }

      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('records each registration with its event, refuses a key registered twice, and deletes them with their bare ticket', () => {
    const { h, event } = setup();
    h.act(event);
    const ticket = h.store.work.findTicket('github', '7')!;
    const reporter = h.store.sessions.session(event.sessionId)!.workItemId;

    expect(h.store.handled.registrations(ticket.id)).toEqual([{ ticketId: ticket.id, key: event.key, at: h.now, sessionId: event.sessionId, workItemId: reporter, playbook: null }]);
    expect(h.store.handled.registeredBy(ticket.id, event.sessionId)).toBe(event.key);
    expect(h.store.handled.registeredBy(ticket.id, 'other')).toBeNull();
    expect(h.store.handled.ended(ticket.id, event.key)).toBe(false);
    expect(() => h.store.handled.register({ ticketId: ticket.id, key: event.key, at: h.now, sessionId: 'other', workItemId: null, playbook: null })).toThrow('UNIQUE');

    h.act({ ...event, release: true, assigned: false });
    expect(h.store.handled.ended(ticket.id, event.key)).toBe(true);
    h.store.deleteBareTicket(ticket.id);
    expect(h.store.handled.registrations(ticket.id)).toEqual([]);
  });
});
