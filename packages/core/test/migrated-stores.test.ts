import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { migratedStores } from '../../../tools/migrated-stores.js';
import { Store } from '../src/db/store.js';
import { SCHEMA_VERSION } from '../src/db/schema.js';

const version = (db: { prepare(sql: string): { get(): unknown } }) => (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;

describe('migratedStores', () => {
  it('opens only the template, and gives every store, connection and file a copy at the current schema', () => {
    // The schema version each open found before Store.open created it.
    const found: number[] = [];
    const migrated = migratedStores((path) => {
      const raw = new DatabaseSync(path);

      found.push(version(raw));
      raw.close();
      return Store.open(path);
    });
    const dir = mkdtempSync(join(tmpdir(), 'migrated-stores-'));
    const closers: (() => void)[] = [];

    try {
      const first = migrated.open();

      closers.push(() => first.close());

      const second = migrated.open();

      closers.push(() => second.close());

      const connection = migrated.connect();

      closers.push(() => connection.close());
      migrated.write(join(dir, 'copy.db'));

      const raw = new DatabaseSync(join(dir, 'copy.db'));

      closers.push(() => raw.close());

      expect(found).toEqual([0, SCHEMA_VERSION, SCHEMA_VERSION]);
      expect(version(connection)).toBe(SCHEMA_VERSION);
      expect(version(raw)).toBe(SCHEMA_VERSION);
    } finally {
      closers.forEach((close) => close());
      rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
    }
  });

  it('gives each copy its own rows', () => {
    const migrated = migratedStores((path) => Store.open(path));
    const one = migrated.open();
    const two = migrated.open();
    const connection = migrated.connect();

    try {
      one.setSourceEnabled('github', true);

      expect(one.enabledSources()).toEqual(new Set(['github']));
      expect(two.enabledSources()).toEqual(new Set());
      expect(connection.prepare('SELECT COUNT(*) AS n FROM sourceStates').get()).toEqual({ n: 0 });
    } finally {
      one.close();
      two.close();
      connection.close();
    }
  });

  it('opens the template again after its first open fails', () => {
    let fail = true;
    const migrated = migratedStores((path) => {
      if (fail) {
        fail = false;
        throw new Error('open failed');
      }

      return Store.open(path);
    });

    expect(() => migrated.connect()).toThrow('open failed');

    const connection = migrated.connect();

    try {
      expect(version(connection)).toBe(SCHEMA_VERSION);
    } finally {
      connection.close();
    }
  });
});
