import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { SCHEMA, SCHEMA_VERSION } from '../schema.js';
import { MIGRATIONS, Store } from '../store.js';
import { migrated } from './migrated.js';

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
  const objects = db.prepare("SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all();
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

describe('the current schema', () => {
  it("equals the schema the migrations reach: every table, column, type, default, constraint, key, index and trigger", () => {
    const chain = migrated.connect();
    const current = new DatabaseSync(':memory:');

    try {
      current.exec(SCHEMA);

      expect(SCHEMA_VERSION).toBe(MIGRATIONS.length);
      expect(shape(current)).toEqual(shape(chain));
    } finally {
      current.close();
      chain.close();
    }
  });

  it('opens as a store at its version without running a migration', () => {
    const dir = mkdtempSync(join(tmpdir(), 'switchboard-schema-'));

    try {
      const path = join(dir, 'new.db');
      const db = new DatabaseSync(path);
      db.exec(SCHEMA);
      db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
      db.close();

      const store = Store.open(path);
      store.close();
      const after = new DatabaseSync(path);

      // A migration would have changed the version or written rows, such as each AUTOINCREMENT table's sequence.
      expect([after.prepare('PRAGMA user_version').get()!['user_version'], after.prepare('SELECT COUNT(*) AS count FROM sqlite_sequence').get()!['count']]).toEqual([SCHEMA_VERSION, 0]);
      after.close();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
