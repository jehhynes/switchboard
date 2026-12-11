import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { FIRST_VERSION, MIGRATIONS, SCHEMA, SCHEMA_VERSION } from '../schema.js';
import { RECORDED_SCHEMA } from './recordedSchema.js';

/** A statement as SQLite stores it, without comments, quotes around names, or spacing that changes nothing; string literals stay as written. */
function normalized(sql: string | null): string | null {
  return sql === null
    ? null
    : sql
        .split(/('(?:[^']|'')*')/)
        .map((part, index) =>
          index % 2 === 1
            ? part
            : part
                .replace(/--[^\n]*/g, '')
                .replaceAll('"', '')
                .replace(/\s+/g, ' ')
                .replace(/\s*([(),])\s*/g, '$1'),
        )
        .join('')
        .trim();
}

/** Every table, column, type, default, key, constraint, index and trigger of `db`, by name. */
function shape(db: DatabaseSync): unknown {
  const objects = db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT GLOB 'sqlite_*' ORDER BY type, name").all();
  const tables = objects.filter((one) => one['type'] === 'table').map((one) => String(one['name']));

  return {
    objects: objects.map((one) => ({ ...one, sql: normalized(one['sql'] as string | null) })),
    tables: Object.fromEntries(
      tables.map((table) => [
        table,
        {
          list: db.prepare(`PRAGMA table_list(${table})`).all(),
          columns: db.prepare(`PRAGMA table_xinfo(${table})`).all(),
          foreignKeys: db.prepare(`PRAGMA foreign_key_list(${table})`).all(),
          indexes: db
            .prepare(`PRAGMA index_list(${table})`)
            .all()
            .sort((a, b) => String(a['name']).localeCompare(String(b['name'])))
            .map((index) => ({ ...index, seq: null, columns: db.prepare(`PRAGMA index_xinfo(${String(index['name'])})`).all() })),
        },
      ]),
    ),
  };
}

/** A database holding `sql`'s schema. */
function schemaOf(sql: string): DatabaseSync {
  const db = new DatabaseSync(':memory:');

  db.exec(sql);
  return db;
}

describe('the current schema', () => {
  it('equals the schema the migration chain reached at version 112 with the later migrations run on it: every table, column, type, default, constraint, key, index and trigger', () => {
    const recorded = schemaOf(`${RECORDED_SCHEMA}; ${MIGRATIONS.join(' ')}`);
    const current = schemaOf(SCHEMA);

    try {
      expect([FIRST_VERSION, SCHEMA_VERSION]).toEqual([112, 115]);
      expect(shape(current)).toEqual(shape(recorded));
    } finally {
      current.close();
      recorded.close();
    }
  });

  // Each changes one thing the comparison must see; a mutation that no longer matches the schema's text fails before it compares.
  it.each([
    ['a column removed', 'blockers TEXT NOT NULL DEFAULT \'[]\',', ''],
    ['a type changed', 'lastPolledAt INTEGER,', 'lastPolledAt TEXT,'],
    ['a default changed', "state TEXT NOT NULL DEFAULT 'none'", "state TEXT NOT NULL DEFAULT 'kept'"],
    ['a check dropped', " CHECK (kind IN ('setup', 'task'))", ''],
    ['a cascade dropped', 'sessionId TEXT NOT NULL UNIQUE REFERENCES sessions(id) ON DELETE CASCADE', 'sessionId TEXT NOT NULL UNIQUE REFERENCES sessions(id)'],
    ['an index dropped', 'CREATE INDEX ticketsByPool ON tickets (pool);', ''],
    ['a uniqueness dropped', 'ticketId INTEGER NOT NULL UNIQUE REFERENCES tickets(id),', 'ticketId INTEGER NOT NULL REFERENCES tickets(id),'],
    ['a table added whose name starts like an internal one', 'CREATE TABLE tickets (', 'CREATE TABLE sqliteX (a); CREATE TABLE tickets ('],
    ['a partial index condition changed', "WHERE status != 'done';", "WHERE status != 'failed';"],
    ['AUTOINCREMENT dropped', 'attempt INTEGER PRIMARY KEY AUTOINCREMENT,', 'attempt INTEGER PRIMARY KEY,'],
    ["a migration's column left out", '    name TEXT,\n    icon TEXT,\n', '    name TEXT,\n'],
    ["a migration's check dropped", " CHECK (color IN ('blue', 'green', 'amber', 'red', 'purple', 'teal', 'pink', 'grey'))", ''],
    ["a migration's index dropped", 'CREATE INDEX workItemsPinned ON workItems (pinnedAt) WHERE pinnedAt IS NOT NULL;', ''],
    ["a migration's mode check dropped", " CHECK (mode IS NULL OR mode IN ('terminal', 'structured'))", ''],
  ])('differs from the recorded schema with %s', (_name, from, to) => {
    const mutated = SCHEMA.replace(from, to);
    const recorded = schemaOf(`${RECORDED_SCHEMA}; ${MIGRATIONS.join(' ')}`);
    const current = schemaOf(mutated);

    try {
      expect(mutated).not.toBe(SCHEMA);
      expect(shape(current)).not.toEqual(shape(recorded));
    } finally {
      current.close();
      recorded.close();
    }
  });
});
