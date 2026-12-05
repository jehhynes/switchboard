import { mkdtempSync, rmSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { decodeExplorerFolder, decodePagePref, decodePageTabs, decodeViewedFile, PageStateQueries } from '../pageState.js';
import { Store } from '../store.js';
import { ownersSql, storeOwners } from './owners.js';
import { migrated } from './migrated.js';

describe('page-state row decoders', () => {
  it('read tabs, a viewed tick, a learned folder and a choice', () => {
    expect(decodePageTabs({ tab: 'console', closed: '[{"path":"chat/a.md","updatedAt":5}]' })).toEqual({ tab: 'console', closed: [{ path: 'chat/a.md', updatedAt: 5 }] });
    expect(decodePageTabs({ tab: null, closed: '[]' })).toEqual({ tab: null, closed: [] });
    expect(decodeViewedFile({ path: 'src/a.ts', hash: 'h1' })).toEqual(['src/a.ts', 'h1']);
    expect(decodeExplorerFolder({ path: 'out/reports' })).toBe('out/reports');
    expect(decodePagePref({ value: 'browser' })).toBe('browser');
  });

  it('read a closed list that is not JSON of closed tabs as none closed, and drop the entries that are not closed tabs', () => {
    expect(decodePageTabs({ tab: 'status', closed: '[{"path":1},' })).toEqual({ tab: 'status', closed: [] });
    expect(decodePageTabs({ tab: 'status', closed: '{"path":"a"}' })).toEqual({ tab: 'status', closed: [] });
    expect(decodePageTabs({ tab: 'status', closed: '[{"path":"a","updatedAt":1},{"path":"b"},null]' })).toEqual({ tab: 'status', closed: [{ path: 'a', updatedAt: 1 }] });
  });

  it('refuse a row whose column has the wrong type, naming the table and column', () => {
    expect(() => decodePageTabs({ tab: 3, closed: '[]' })).toThrow("A pageTabs row's tab is not text.");
    expect(() => decodePageTabs({ tab: null, closed: null })).toThrow("A pageTabs row's closed is not text.");
    expect(() => decodeViewedFile({ path: null, hash: 'h1' })).toThrow("A viewedFiles row's path is not text.");
    expect(() => decodeViewedFile({ path: 'src/a.ts', hash: 7 })).toThrow("A viewedFiles row's hash is not text.");
    expect(() => decodeExplorerFolder({ path: 1n })).toThrow("An explorerFolders row's path is not text.");
    expect(() => decodePagePref({ value: undefined })).toThrow("A pagePrefs row's value is not text.");
  });
});

describe('PageStateQueries', () => {
  let db: DatabaseSync;

  beforeEach(() => {
    db = migrated.connect();
    db.exec(ownersSql([7, 8]));
  });

  afterEach(() => {
    db.close();
  });

  it('keeps tabs, viewed ticks, choices, recent folders and learned folders in a database given only its connection', () => {
    const page = new PageStateQueries(db);

    page.setPageTabs(7, { tab: 'browser', closed: [{ path: 'chat/a.md', updatedAt: 5 }] });
    page.setViewedFile(7, 'src/a.ts', 'h1', 10);
    page.setViewedFile(7, 'src/a.ts', 'c1', 11, 'b..c');
    page.setPagePref('sample', 'browser');
    page.rememberFolders(['D:/acme/app'], (a, b) => a === b);
    expect(page.addExplorerFolder('D:/acme/app', 'out/reports', 12)).toBe(true);
    expect(page.addExplorerFolder('D:/acme/app', 'out/reports', 13)).toBe(false);

    expect(page.pageTabs(7)).toEqual({ tab: 'browser', closed: [{ path: 'chat/a.md', updatedAt: 5 }] });
    expect(page.viewedFiles(7)).toEqual(new Map([['src/a.ts', 'h1']]));
    expect(page.viewedFiles(7, 'b..c')).toEqual(new Map([['src/a.ts', 'c1']]));
    expect(page.pagePref('sample')).toBe('browser');
    expect(page.recentFolders()).toEqual(['D:/acme/app']);
    expect(page.explorerFolders('D:/acme/app')).toEqual(['out/reports']);
  });

  it("forgets a deleted work item's tabs and viewed ticks, and keeps another's and the choices", () => {
    const page = new PageStateQueries(db);

    page.setPageTabs(7, { tab: 'console', closed: [] });
    page.setPageTabs(8, { tab: 'browser', closed: [] });
    page.setViewedFile(7, 'src/a.ts', 'h1', 10);
    page.setViewedFile(7, 'src/a.ts', 'c1', 11, 'b..c');
    page.setViewedFile(8, 'src/a.ts', 'h2', 12);
    page.setPagePref('sample', 'browser');
    // Foreign keys take the work item's tabs and ticks with it.
    db.exec('DELETE FROM workItems WHERE id = 7');

    expect(page.pageTabs(7)).toBeNull();
    expect(page.viewedFiles(7)).toEqual(new Map());
    expect(page.viewedFiles(7, 'b..c')).toEqual(new Map());
    expect(page.pageTabs(8)).toEqual({ tab: 'browser', closed: [] });
    expect(page.viewedFiles(8)).toEqual(new Map([['src/a.ts', 'h2']]));
    expect(page.pagePref('sample')).toBe('browser');
  });

  it('fails reading a stored row that does not hold page state, rather than returning it', () => {
    // A blob, which a text column keeps as stored.
    const page = new PageStateQueries(db);

    db.exec("INSERT INTO pageTabs (workItemId, tab, closed) VALUES (7, x'00', '[]')");
    db.exec("INSERT INTO viewedFiles (workItemId, range, path, hash, at) VALUES (7, '', 'src/a.ts', x'00', 1)");
    db.exec("INSERT INTO explorerFolders (root, path, at) VALUES ('D:/acme/app', x'00', 1)");
    db.exec("INSERT INTO pagePrefs (name, value) VALUES ('sample', x'00')");
    expect(() => page.pageTabs(7)).toThrow("A pageTabs row's tab is not text.");
    expect(() => page.viewedFiles(7)).toThrow("A viewedFiles row's hash is not text.");
    expect(() => page.explorerFolders('D:/acme/app')).toThrow("An explorerFolders row's path is not text.");
    expect(() => page.pagePref('sample')).toThrow("A pagePrefs row's value is not text.");
  });
});

describe('Store.pageState', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'switchboard-page-state-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('reads page state through a read-only store and refuses to write it there', () => {
    const path = join(dir, 'page.db');

    migrated.write(path);

    const store = Store.open(path);

    store.pageState.setPagePref('sample', 'browser');
    store.close();

    const readOnly = Store.openReadOnly(path);

    expect(readOnly.pageState.pagePref('sample')).toBe('browser');
    expect(() => readOnly.pageState.setPagePref('sample', 'history')).toThrow(/readonly/);
    readOnly.close();
  });

  it("drops a work item's tabs and viewed ticks when the store deletes the work item", () => {
    const store = migrated.open();

    storeOwners(store, [7]);
    store.pageState.setPageTabs(7, { tab: 'console', closed: [] });
    store.pageState.setViewedFile(7, 'src/a.ts', 'h1', 10);
    store.deleteWorkItem(7);
    expect(store.pageState.pageTabs(7)).toBeNull();
    expect(store.pageState.viewedFiles(7)).toEqual(new Map());
    store.close();
  });
});
