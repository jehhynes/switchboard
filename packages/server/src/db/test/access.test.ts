import { mkdtempSync, rmSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { AccessQueries, decodePageSession } from '../access.js';
import { Store } from '../store.js';
import { migrated } from './migrated.js';

const ROW = { hash: 'h', createdAt: 100, usedAt: 200, label: 'Mac · Safari', host: null, login: null };

describe('decodePageSession', () => {
  it('reads a sign-in on this computer and one paired through a remote host', () => {
    expect(decodePageSession(ROW)).toEqual(ROW);
    expect(decodePageSession({ ...ROW, host: 'pc.example.com', login: 'someone@example.com' })).toEqual({ ...ROW, host: 'pc.example.com', login: 'someone@example.com' });
    // A time the schema stores as a real number reads as stored.
    expect(decodePageSession({ ...ROW, usedAt: 200.5 })).toEqual({ ...ROW, usedAt: 200.5 });
  });

  it('refuses a row whose column has the wrong type, naming the column', () => {
    expect(() => decodePageSession({ ...ROW, hash: null })).toThrow("A pageSessions row's hash is not text.");
    expect(() => decodePageSession({ ...ROW, createdAt: '100' })).toThrow("A pageSessions row's createdAt is not a number.");
    expect(() => decodePageSession({ ...ROW, usedAt: 200n })).toThrow("A pageSessions row's usedAt is not a number.");
    expect(() => decodePageSession({ ...ROW, label: null })).toThrow("A pageSessions row's label is not text.");
    expect(() => decodePageSession({ ...ROW, host: 7 })).toThrow("A pageSessions row's host is not text.");
    expect(() => decodePageSession({ ...ROW, login: undefined })).toThrow("A pageSessions row's login is not text.");
  });
});

describe('AccessQueries', () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = migrated.connect();
  });

  afterEach(() => {
    db.close();
  });

  it('keeps sign-ins in a database given only its connection', () => {
    const access = new AccessQueries(db);

    access.savePageSession('a', 100);
    access.savePageSession('b', 200, { label: 'Android · Chrome', host: 'pc.example.com', login: 'someone@example.com' });
    expect(access.pageSessions()).toEqual([
      { hash: 'b', createdAt: 200, usedAt: 200, label: 'Android · Chrome', host: 'pc.example.com', login: 'someone@example.com' },
      { hash: 'a', createdAt: 100, usedAt: 100, label: '', host: null, login: null },
    ]);
  });

  it('fails reading a stored row that does not hold a sign-in, rather than returning it', () => {
    const access = new AccessQueries(db);

    db.exec("INSERT INTO pageSessions (hash, createdAt, usedAt) VALUES ('p', 1, 'soon')");
    expect(() => access.pageSession('p')).toThrow("A pageSessions row's usedAt is not a number.");
    expect(() => access.pageSessions()).toThrow("A pageSessions row's usedAt is not a number.");
  });
});

describe('Store.access', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'switchboard-access-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('reads sign-ins through a read-only store and refuses to write them there', () => {
    const path = join(dir, 'access.db');

    migrated.write(path);

    const store = Store.open(path);

    store.access.savePageSession('p', 100);
    store.close();

    const readOnly = Store.openReadOnly(path);

    expect(readOnly.access.pageSession('p')).toMatchObject({ hash: 'p', usedAt: 100 });
    expect(() => readOnly.access.savePageSession('q', 200)).toThrow(/readonly/);
    readOnly.close();
  });
});
