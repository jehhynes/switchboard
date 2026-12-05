import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OPERATION_KEPT_MS } from '../operations.js';
import { MIGRATIONS, Store } from '../store.js';
import { legacyDb, withoutOperations } from './legacyDb.js';
import { migrated } from './migrated.js';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'switchboard-operations-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('OperationQueries', () => {
  it('opens a database written before operations were kept and keeps one per sign-in, command and operation ID', () => {
    const path = join(dir, 'old.db');

    migrated.write(path);

    const migration = MIGRATIONS.findIndex((one) => one.includes('CREATE TABLE operations'));
    const raw = legacyDb(path);

    expect(migration).toBeGreaterThan(0);
    withoutOperations(raw);
    raw.exec(`PRAGMA user_version = ${migration}`);
    raw.close();

    const store = Store.open(path);

    try {
      expect(store.operations.find('a', 'new-session', 'one')).toBeNull();
      store.operations.save('a', 'new-session', 'one', { input: 'i1', result: '{"workItemId":1}' }, 1_000);
      expect(store.operations.find('a', 'new-session', 'one')).toEqual({ input: 'i1', result: '{"workItemId":1}' });
      // Another sign-in or command has its own operations.
      expect(store.operations.find('b', 'new-session', 'one')).toBeNull();
      expect(store.operations.find('a', 'page-session', 'one')).toBeNull();
      expect(() => store.operations.save('a', 'new-session', 'one', { input: 'i2', result: '{}' }, 2_000)).toThrow();
      expect(store.operations.find('a', 'new-session', 'one')).toEqual({ input: 'i1', result: '{"workItemId":1}' });
      // A save drops the operations older than they are kept.
      store.operations.save('a', 'new-session', 'two', { input: 'i3', result: '{}' }, 1_000 + OPERATION_KEPT_MS);
      expect(store.operations.find('a', 'new-session', 'one')).not.toBeNull();
      store.operations.save('a', 'new-session', 'three', { input: 'i4', result: '{}' }, 1_001 + OPERATION_KEPT_MS);
      expect(store.operations.find('a', 'new-session', 'one')).toBeNull();
      expect(store.operations.find('a', 'new-session', 'two')).not.toBeNull();
    } finally {
      store.close();
    }
  });
});
