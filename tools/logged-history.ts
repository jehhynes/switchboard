import type { DatabaseSync } from 'node:sqlite';

/**
 * Restores the activity log's shape before its last migration: the `changes` table of rows earlier servers logged, empty, and each event's
 * logged detail, null, with its fact optional, as a server that recorded every event's fact and changes left them.
 */
export function beforeLoggedHistoryConverted(db: DatabaseSync): void {
  db.exec(`CREATE TABLE changes (
      id INTEGER PRIMARY KEY AUTOINCREMENT, eventId INTEGER NOT NULL, ticketId INTEGER NOT NULL, workItemId INTEGER, sessionId TEXT,
      entity TEXT NOT NULL, entityId TEXT NOT NULL, op TEXT NOT NULL, fields TEXT NOT NULL
    );
    CREATE INDEX changesByTicket ON changes (ticketId);
    CREATE INDEX changesByWorkItem ON changes (workItemId);
    CREATE TABLE eventsBefore (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, type TEXT NOT NULL, actor TEXT NOT NULL, ticketId INTEGER, workItemId INTEGER,
      sessionId TEXT, detail TEXT, refused TEXT, fact TEXT, triageId INTEGER
    );
    INSERT INTO eventsBefore (id, at, type, actor, ticketId, workItemId, sessionId, refused, fact, triageId)
      SELECT id, at, type, actor, ticketId, workItemId, sessionId, refused, fact, triageId FROM events;
    DELETE FROM sqlite_sequence WHERE name = 'eventsBefore';
    INSERT INTO sqlite_sequence (name, seq) SELECT 'eventsBefore', seq FROM sqlite_sequence WHERE name = 'events';
    PRAGMA foreign_keys = OFF;
    DROP TABLE events;
    ALTER TABLE eventsBefore RENAME TO events;
    CREATE INDEX eventsByTicket ON events (ticketId);`);
}
