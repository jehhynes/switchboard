import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { convertLoggedHistory } from '../loggedHistory.js';
import { MIGRATIONS, Store } from '../store.js';
import { Harness, issue } from '../../transitions/test/flowHarness.js';
import { beforeLoggedHistoryConverted } from '../../../../../tools/logged-history.js';
import { migrated } from './migrated.js';

/** Event IDs past the polled ticket's own. */
const FIRST = 100;

describe('the last migration', () => {
  it('words each event an earlier server logged by a fact and its rows as changes, and drops each event, with its recorded changes, and each field History has no words for', () => {
    const dir = mkdtempSync(join(tmpdir(), 'switchboard-logged-'));
    const after: (() => void)[] = [];

    try {
      const path = join(dir, 'old.db');
      migrated.write(path);
      const h = new Harness({ store: Store.open(path) });
      h.poll(issue('1'));
      const ticketId = h.store.work.findTicket('github', '1')!.id;
      const workItemId = h.store.work.workItemsForTicket(ticketId)[0]!.id;
      h.store.close();

      const db = new DatabaseSync(path);
      after.push(() => db.close());
      beforeLoggedHistoryConverted(db);
      db.exec(`PRAGMA user_version = ${MIGRATIONS.length - 1}`);
      const event = db.prepare('INSERT INTO events (id, at, type, actor, ticketId, workItemId, sessionId, detail) VALUES (?, ?, ?, ?, ?, ?, NULL, ?)');
      const row = db.prepare("INSERT INTO changes (eventId, ticketId, workItemId, sessionId, entity, entityId, op, fields) VALUES (?, ?, ?, NULL, ?, ?, 'update', ?)");
      const at = h.now + 1;

      // A snooze, worded by its fact and its row.
      event.run(FIRST, at, 'snooze', 'operator', ticketId, null, JSON.stringify({ until: null }));
      row.run(FIRST, ticketId, null, 'ticket', String(ticketId), JSON.stringify({ snoozed: [false, true], snoozedUntil: [null, null] }));
      // A poll whose first row keeps the warning and drops a field no server words, and whose second row holds only that field.
      event.run(FIRST + 1, at, 'poll', 'source', ticketId, null, JSON.stringify({ source: 'github' }));
      row.run(FIRST + 1, ticketId, workItemId, 'workItem', String(workItemId), JSON.stringify({ warning: [null, 'Odd'], custom: [1, 2] }));
      row.run(FIRST + 1, ticketId, null, 'ticket', String(ticketId), JSON.stringify({ custom: [1, 2] }));
      // Commands History has no words for, one with a recorded change, and a registration a server recorded with a fact before it stopped logging them.
      const recorded = db.prepare('INSERT INTO eventChanges (eventId, write, ticketId, workItemId, triageId, change) VALUES (?, 1, ?, ?, NULL, ?)');
      event.run(FIRST + 2, at, 'open-question', 'operator', ticketId, workItemId, null);
      recorded.run(FIRST + 2, ticketId, workItemId, JSON.stringify({ ticketId, workItemId, sessionId: null, type: 'error', error: null }));
      event.run(FIRST + 4, at, 'register', 'operator', ticketId, workItemId, null);
      db.prepare(`UPDATE events SET fact = '{"type":"registered"}' WHERE id = ${FIRST + 4}`).run();
      recorded.run(FIRST + 4, ticketId, workItemId, JSON.stringify({ ticketId, workItemId, sessionId: null, type: 'warning', warning: null }));
      // An event with no fact whose only row is dropped.
      event.run(FIRST + 3, at, 'mystery', 'server', ticketId, null, null);
      row.run(FIRST + 3, ticketId, null, 'ticket', String(ticketId), JSON.stringify({ custom: [1, 2] }));
      // A pool triage's row, which names no work item.
      event.run(FIRST + 5, at, 'poll', 'source', ticketId, null, JSON.stringify({ source: 'github' }));
      row.run(FIRST + 5, ticketId, null, 'triage', '7', JSON.stringify({ focus: [null, 'Billing'] }));

      db.exec('BEGIN');
      expect(convertLoggedHistory(db)).toEqual({ facts: 3, rows: 3, changes: 3, droppedEvents: 3, droppedRows: 2 });
      db.exec('COMMIT');

      // Migrations run with foreign keys off and fail unless every reference holds.
      expect(db.prepare('PRAGMA foreign_key_check').all()).toEqual([]);

      const events = db.prepare(`SELECT id, fact FROM events WHERE id >= ${FIRST} ORDER BY id`).all().map((one) => [one['id'], JSON.parse(String(one['fact']))]);
      const changes = db.prepare(`SELECT eventId, write, triageId, change FROM eventChanges WHERE eventId >= ${FIRST} ORDER BY id`).all().map((one) => [one['eventId'], one['write'], one['triageId'], JSON.parse(String(one['change']))]);

      expect(events).toEqual([
        [FIRST, { type: 'snoozed', until: null }],
        // History words a poll logged before facts by its changes alone.
        [FIRST + 1, { type: 'changed' }],
        [FIRST + 5, { type: 'changed' }],
      ]);
      expect(changes).toEqual([
        [FIRST, 1, null, { ticketId, workItemId: null, sessionId: null, type: 'snoozed', snoozed: true, until: null }],
        [FIRST + 1, 1, null, { ticketId, workItemId, sessionId: null, type: 'warning', warning: 'Odd' }],
        // Deleting the work item a pick later attaches the triage to finds the change by the triage's ID.
        [FIRST + 5, 1, 7, { ticketId, workItemId: null, sessionId: null, type: 'field', entity: 'triage', field: 'focus', from: null, to: 'Billing' }],
      ]);
    } finally {
      for (const close of after) close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
