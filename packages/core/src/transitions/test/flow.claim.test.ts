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
  h.store.work.updateWorkItem(h.store.sessions.session(sessionId)!.workItemId, { playbook: 'support:defect' });
  const event = { type: 'claim' as const, sessionId, source: 'github', sourceKey: '7', ref: '#7', repo: '', title: 'Fix', url: 'https://github.com/acme/widgets/issues/7', key: 'issue:assignment-1', release: false, assigned: true };
  return { h, event };
}

describe('claims', () => {
  it('claims before publication, survives status changes and starts normal work on a between-poll reassignment', () => {
    const { h, event } = setup();
    expect(h.send(event).refused).toBeNull();
    const ticket = h.store.work.findTicket('github', '7')!;
    expect(h.poll()).toEqual([]);
    expect(h.poll(issue('7'))).toEqual([]);
    expect(h.store.work.workItemsForTicket(ticket.id)).toEqual([]);
    expect(h.poll(issue('7', false))).toEqual([]);
    expect(h.store.work.ticket(ticket.id)?.claimKey).toBe(event.key);
    h.poll(issue('7'));
    const returned = h.act({ type: 'poll', source: 'github', tickets: [issue('7')], assignments: [{ ticketId: ticket.id, expectedKey: event.key, key: 'issue:assignment-2' }] });
    expect(returned.map((action) => action.type)).toEqual(['triage']);
    expect(h.store.work.ticket(ticket.id)?.claimKey).toBeNull();
    expect(h.store.claims.released(ticket.id, event.key)).toBe(true);
    expect(h.send(event).refused).toContain('already released');
    expect(h.send({ ...event, key: 'issue:assignment-2' }).refused).toContain('earlier assignment');
  });

  it('clears on actual unassignment while the reporting work is open', () => {
    const { h, event } = setup();
    h.act(event);
    const ticket = h.store.work.findTicket('github', '7')!;
    h.act({ type: 'poll', source: 'github', tickets: [], assignments: [{ ticketId: ticket.id, expectedKey: event.key, key: null }] });
    expect(h.store.work.ticket(ticket.id)?.claimKey).toBeNull();
    expect(h.poll(issue('7')).map((action) => action.type)).toEqual(['triage']);
  });

  it('releases the claim when the reporting work item is done and triages the assigned ticket with the claim as earlier work', () => {
    const { h, event } = setup();
    h.act(event);
    h.poll(issue('7'));
    const ticket = h.store.work.findTicket('github', '7')!;
    const claimedAt = h.now;
    h.now += 30 * MINUTE;
    const actions = h.act({ type: 'mark-done', workItemId: h.store.sessions.session(event.sessionId)!.workItemId });
    expect(actions).toEqual([expect.objectContaining({ type: 'triage', actedOn: { at: claimedAt, playbook: 'support:defect' } })]);
    expect(h.store.work.ticket(ticket.id)?.claimKey).toBeNull();
    expect(h.store.claims.released(ticket.id, event.key)).toBe(true);
    expect(h.store.ticketHistory(ticket.id)!.events.at(-1)?.changes.flat()).toContainEqual(expect.objectContaining({ ticketId: ticket.id, type: 'claim', key: null, released: true }));
    expect(h.send(event).refused).toContain('open work item');
  });

  it('releases the claim without work for an unassigned ticket, which gets work when assigned', () => {
    const { h, event } = setup();
    h.act(event);
    const ticket = h.store.work.findTicket('github', '7')!;
    expect(h.act({ type: 'mark-done', workItemId: h.store.sessions.session(event.sessionId)!.workItemId })).toEqual([]);
    expect(h.store.work.ticket(ticket.id)?.claimKey).toBeNull();
    expect(h.store.work.workItemsForTicket(ticket.id)).toEqual([]);
    expect(h.poll(issue('7')).map((action) => action.type)).toEqual(['triage']);
  });

  it('releases the claim when the reporting work item is deleted, keeping its playbook as earlier work and the target audit', () => {
    const { h, event } = setup();
    const reporter = h.store.sessions.session(event.sessionId)!.workItemId;
    h.store.work.updateWorkItem(reporter, { playbook: 'support:defect' });
    const claimedAt = h.now;
    h.act(event);
    h.poll(issue('7'));
    const ticket = h.store.work.findTicket('github', '7')!;
    h.now += 30 * MINUTE;
    const actions = h.act({ type: 'delete', workItemId: reporter });
    expect(h.store.work.workItem(reporter)).toBeNull();
    expect(actions.filter((action) => action.type === 'triage')).toEqual([expect.objectContaining({ actedOn: { at: claimedAt, playbook: 'support:defect' } })]);
    expect(h.store.work.ticket(ticket.id)?.claimKey).toBeNull();
    const history = h.store.ticketHistory(ticket.id)!;
    expect(history.events.some((entry) => entry.type === 'claim' && entry.fact?.type === 'claim-reported')).toBe(true);
  });

  it('releases the claim on the next event for a reporter deleted without a flow event', () => {
    const { h, event } = setup();
    h.act(event);
    h.poll(issue('7'));
    const ticket = h.store.work.findTicket('github', '7')!;
    h.store.deleteWorkItem(h.store.sessions.session(event.sessionId)!.workItemId);
    expect(h.store.work.ticket(ticket.id)?.claimKey).toBe(event.key);
    expect(h.act({ type: 'tick' }).map((action) => action.type)).toEqual(['triage']);
    expect(h.store.work.ticket(ticket.id)?.claimKey).toBeNull();
  });

  it('keeps the assignment claimed while the reporting work item is open', () => {
    const { h, event } = setup();
    h.act(event);
    h.poll(issue('7'));
    h.act({ type: 'tick' });
    expect(h.store.work.findTicket('github', '7')?.claimKey).toBe(event.key);
  });

  it('releases only the named key and retries do not restore a released claim', () => {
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

  it('refuses a claim from a work item without a playbook and keeps the target work', () => {
    const { h, event } = setup();
    h.store.work.updateWorkItem(h.store.sessions.session(event.sessionId)!.workItemId, { playbook: null });
    h.poll(issue('7'));
    const ticket = h.store.work.findTicket('github', '7')!;
    const items = h.store.work.workItemsForTicket(ticket.id);
    expect(h.send(event).refused).toContain('requires a work item with a playbook');
    expect(h.store.work.workItemsForTicket(ticket.id)).toEqual(items);
    expect(h.store.claims.forTicket(ticket.id)).toEqual([]);
  });

  it('acknowledges a matching claim only for its eligible owner', () => {
    const { h, event } = setup();
    h.act(event);
    const owner = h.store.sessions.session(event.sessionId)!.workItemId;
    const sessionId = h.started(h.act({ type: 'adhoc', prompt: 'Other work', repoRoot: 'D:/repo', start: true })[0]);
    const other = { ...event, sessionId };
    const withoutPlaybook = h.send(other).refused;
    h.store.work.updateWorkItem(h.store.sessions.session(sessionId)!.workItemId, { playbook: 'dev:question' });
    expect([withoutPlaybook, h.send(other).refused, h.send(event).refused]).toEqual([
      expect.stringContaining('requires a work item with a playbook'), expect.stringContaining(`work item ${owner}`), null,
    ]);
  });

  it('creates work on the next event for an assigned ticket whose incomplete claim was dropped', () => {
    const dir = mkdtempSync(join(tmpdir(), 'switchboard-claim-'));
    try {
      const path = join(dir, 'incomplete.db');
      const version = MIGRATIONS.findIndex((migration) => migration.includes('CREATE TABLE claims ('));
      const raw = legacyDb(path);
      raw.exec(MIGRATIONS.slice(0, version).join(';'));
      raw.exec(`PRAGMA user_version = ${version};
        INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot, handledAssignmentKey)
          VALUES (3, 'github', '7', 'Fix', '', 1, '', 'active');
        INSERT INTO handledAssignments (ticketId, key, at, sessionId) VALUES (3, 'active', 1, 'old');`);
      raw.close();
      const store = Store.open(path);
      try {
        const h = new Harness({ store });
        expect(h.act({ type: 'tick' })).toMatchObject([{ type: 'triage', ticket: { id: 3 } }]);
        expect(store.work.ticket(3)?.claimKey).toBeNull();
        expect(store.work.workItemsForTicket(3)).toHaveLength(1);
      } finally {
        store.close();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('removes unstarted duplicate work and ignores its late triage result', () => {
    const { h, event } = setup();
    const action = h.poll(issue('7'))[0];
    expect(action?.type).toBe('triage');
    h.act(event);
    expect(h.triaged(action, 'dev:develop')).toEqual([]);
    expect(h.store.work.workItemsForTicket(h.store.work.findTicket('github', '7')!.id)).toEqual([]);
  });

  it('refuses a claim once a duplicate session start has been emitted', () => {
    const { h, event } = setup();
    const triage = h.poll(issue('7'))[0];
    const starts = h.triaged(triage, 'dev:develop');
    expect(starts[0]?.type).toBe('start-session');
    expect(h.send(event).refused).toContain('already has started work');
    expect(h.store.work.findTicket('github', '7')?.claimKey).toBeNull();
  });

  it('refuses adoption and direct deletion of a claimed target', () => {
    const { h, event } = setup();
    h.act(event);
    const ticket = h.store.work.findTicket('github', '7')!;
    expect(h.send({ type: 'ticket', sessionId: event.sessionId, source: 'github', sourceKey: '7', ref: '#7', repo: '', title: 'Fix', url: ticket.url, playbook: null }).refused).toContain('already has');
    expect(() => h.store.deleteBareTicket(ticket.id)).toThrow('claim');
  });

  it('rejects unknown, finished and own-ticket claims', () => {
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
    expect(h.store.ticketHistory(first.id)!.events.at(-1)?.fact).toEqual({ type: 'claim-released', released: [
      { ticketId: first.id, reason: 'unassigned' }, { ticketId: second.id, reason: 'reassigned' },
    ] });
  });

  it('restores complete claims from History and releases them after a restart', () => {
    const dir = mkdtempSync(join(tmpdir(), 'switchboard-claim-'));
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
      const event = { type: 'claim' as const, sessionId, source: 'github', sourceKey: '7', ref: '#7', repo: '', title: 'Fix', url: 'https://github.com/acme/app/issues/7', key: 'issue:assignment-1', release: false, assigned: true };
      const released = { ...event, sourceKey: '8', ref: '#8', url: 'https://github.com/acme/app/issues/8', key: 'issue:assignment-8' };
      const unassigned = { ...event, sourceKey: '9', ref: '#9', url: 'https://github.com/acme/app/issues/9', key: 'issue:assignment-9' };
      const claimedAt = before.now;

      expect([event, released, unassigned].map((one) => before.send(one).refused)).toEqual([null, null, null]);
      before.poll(issue('7'));
      before.now += MINUTE;
      expect(before.send({ ...released, release: true, assigned: false }).refused).toBeNull();
      const [open7, released8, unassigned9] = ['7', '8', '9'].map((key) => before.store.work.findTicket('github', key)!.id);
      before.act({ type: 'poll', source: 'github', tickets: [issue('7')], assignments: [{ ticketId: unassigned9!, expectedKey: unassigned.key, key: null }] });
      const history = [open7, released8].map((id) => before.store.ticketHistory(id!));
      before.store.close();

      // The schema before the table, holding what History logged; the last claim as logged before its work item was.
      const raw = legacyDb(path);
      withoutApprovalRecords(raw);
      raw.exec(`UPDATE events SET type = 'handled' WHERE type = 'claim';
        UPDATE events SET fact = json_set(fact, '$.type', 'handled-reported') WHERE type = 'handled';
        UPDATE changes SET fields = json_object('handledAssignmentKey', json_extract(fields, '$.claimKey')) WHERE json_type(fields, '$.claimKey') = 'array';`);
      // An earlier server kept each claim in its event's detail, which the table's migration reads.
      raw.exec(
        "UPDATE events SET detail = (SELECT json_object('key', h.key, 'reportedBySessionId', h.sessionId, 'reportedByWorkItemId', h.workItemId, 'reportedByPlaybook', h.playbook) FROM handledAssignments h WHERE h.ticketId IN (SELECT ticketId FROM changes WHERE eventId = events.id)) WHERE type = 'handled' AND json_extract(fact, '$.release') = 0",
      );
      raw.exec(`DROP TABLE handledAssignments; PRAGMA user_version = ${MIGRATIONS.findIndex((migration) => migration.includes('CREATE TABLE handledAssignments'))}`);
      raw.exec(`UPDATE events SET detail = json_remove(detail, '$.reportedByWorkItemId', '$.reportedByPlaybook') WHERE type = 'handled' AND json_extract(detail, '$.key') = '${unassigned.key}'`);
      raw.close();

      const after = new Harness({ store: open(path) });
      after.now = claimedAt + 30 * MINUTE;

      // History reads the same, but for the claims' detail written above.
      const withoutDetail = (one: TicketHistory) => ({ ...one, events: one.events.map((entry) => ({ ...entry, detail: null })) });

      expect([open7, released8].map((id) => withoutDetail(after.store.ticketHistory(id!)!))).toEqual(history.map((one) => withoutDetail(loggedHistory(one!))));

      expect([open7, released8, unassigned9].map((id) => after.store.claims.forTicket(id!))).toEqual([
        [{ ticketId: open7, key: event.key, at: claimedAt, sessionId, workItemId: reporter, playbook: 'support:defect' }],
        [{ ticketId: released8, key: released.key, at: claimedAt, sessionId, workItemId: reporter, playbook: 'support:defect' }],
        [],
      ]);
      expect(after.send({ ...event, key: 'issue:assignment-2' }).refused).toContain('earlier assignment');
      expect(after.send({ ...released, release: true, assigned: false }).refused).toBeNull();
      expect(after.send(released).refused).toContain('already released');
      expect(after.send(unassigned).refused).toBeNull();
      expect(after.store.work.ticket(open7!)?.claimKey).toBe(event.key);

      // Restarted again on the migrated database, the reporter's end releases the claim and triages the ticket with it as earlier work.
      after.store.close();
      const restarted = new Harness({ store: open(path) });
      restarted.now = after.now;

      expect(restarted.act({ type: 'mark-done', workItemId: reporter })).toEqual([expect.objectContaining({ type: 'triage', actedOn: { at: claimedAt, playbook: 'support:defect' } })]);
      expect(restarted.store.work.ticket(open7!)?.claimKey).toBeNull();
      expect(restarted.store.claims.released(open7!, event.key)).toBe(true);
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

  it('records each claim with its event, refuses a key claimed twice, and deletes them with their bare ticket', () => {
    const { h, event } = setup();
    h.act(event);
    const ticket = h.store.work.findTicket('github', '7')!;
    const reporter = h.store.sessions.session(event.sessionId)!.workItemId;

    expect(h.store.claims.forTicket(ticket.id)).toEqual([{ ticketId: ticket.id, key: event.key, at: h.now, sessionId: event.sessionId, workItemId: reporter, playbook: 'support:defect' }]);
    expect(h.store.claims.claimedBy(ticket.id, event.sessionId)).toBe(event.key);
    expect(h.store.claims.claimedBy(ticket.id, 'other')).toBeNull();
    expect(h.store.claims.released(ticket.id, event.key)).toBe(false);
    expect(() => h.store.claims.claim({ ticketId: ticket.id, key: event.key, at: h.now, sessionId: 'other', workItemId: reporter, playbook: 'support:defect' })).toThrow('UNIQUE');

    h.act({ ...event, release: true, assigned: false });
    expect(h.store.claims.released(ticket.id, event.key)).toBe(true);
    h.store.deleteBareTicket(ticket.id);
    expect(h.store.claims.forTicket(ticket.id)).toEqual([]);
  });
});
