import { beforeEach, describe, expect, it } from 'vitest';
import { parseTabSets, TAB_SETS_KEPT, tabSets, withTabSet } from '../tabSets.js';
import type { ChosenTabs, TabSet, TabSetPart } from '../tabSets.js';
import { isLinkSet } from '../iframeBrowser.js';
import { validDocuments } from '../../documents/documents.js';
import { validRepositoryTabs } from '../../files/repositoryFeature.js';
import { deviceStorage } from '../../shell/deviceStorage.js';

describe("each work item's kept tabs (tabSets.ts)", () => {
  beforeEach(() => localStorage.clear());

  it('keeps each work item\'s tabs, the latest last and at most TAB_SETS_KEPT, and drops a malformed set', () => {
    const documentFields = { artifact: null, files: [{ target: 'src/a.ts', line: 3 }, { target: 'src/b.ts', line: null }], file: 1 };
    const repositoryFields = { changes: true, changesFile: 'src/a.ts', filesTab: false, filesFile: null };
    const set: TabSet = { side: 'diff', tab: 'conversation', parts: { documents: documentFields, repository: repositoryFields } };
    /** The set with one part's fields changed. */
    const withPart = (name: string, fields: Record<string, unknown>): TabSet => ({ ...set, parts: { ...set.parts, [name]: { ...set.parts[name], ...fields } } });
    let sets: Record<string, TabSet> = {};

    for (let at = 1; at <= TAB_SETS_KEPT + 5; at++) {
      sets = withTabSet(sets, at, withPart('documents', { file: at % 2 }));
    }

    // A work item opened again is the latest, not in its number's place.
    sets = withTabSet(sets, 10, set);
    expect(Object.keys(sets)).toHaveLength(TAB_SETS_KEPT);
    expect(Object.keys(sets).at(-1)).toBe('w10');
    expect(Object.keys(sets)[0]).toBe('w6');
    // The documents' fields (documents.ts): the artifact shown, and the file tabs with the index of the one shown.
    const documents: TabSetPart = { valid: validDocuments, keep: () => ({}), restore: () => {} };

    expect(parseTabSets(JSON.stringify(sets), { documents })).toEqual(sets);
    // The Changes and Files tabs' fields (repositoryFeature.tsx): whether each was open, and its file.
    const repository: TabSetPart = { valid: validRepositoryTabs, keep: () => ({}), restore: () => {} };

    expect(
      parseTabSets(
        JSON.stringify({ w1: set, w2: withPart('documents', { file: 2 }), w3: withPart('documents', { files: [{ target: 1, line: null }] }), w4: withPart('repository', { changes: 'yes' }), '5': set, w6: null }),
        { documents, repository },
      ),
    ).toEqual({ w1: set });
    // A set keeps a feature's part, one whose part the feature refuses is malformed, and one that named Status keeps the name.
    const open: TabSetPart = { valid: (kept) => kept['open'] === undefined || typeof kept['open'] === 'boolean', keep: () => ({}), restore: () => {} };

    expect(parseTabSets(JSON.stringify({ w1: withPart('open', { open: true }), w2: withPart('open', { open: 'yes' }), w3: { ...set, side: 'status', tab: 'status' }, w4: { ...set, side: 'history', tab: 'history' } }), { open })).toEqual({
      w1: withPart('open', { open: true }),
      w3: { ...set, side: 'status', tab: 'status' },
      w4: { ...set, side: 'history', tab: 'history' },
    });
    // The link tabs' part (linksFeature.ts): those open with their names, the closed ones and the one selected.
    const linkTabs: TabSetPart = { valid: (kept) => kept['links'] === undefined || isLinkSet(kept['links']), keep: () => ({}), restore: () => {} };
    const links = { open: [{ url: 'https://github.com/o/r/pull/7', name: 'PR #7' }], closed: ['https://github.com/o/r/issues/1'], selected: 'https://github.com/o/r/pull/7' };

    expect(
      parseTabSets(
        JSON.stringify({
          w1: withPart('links', { links }),
          w2: withPart('links', { links: { ...links, open: [{ url: 1, name: 'x' }] } }),
          w3: withPart('links', { links: { ...links, closed: 'x' } }),
          w4: withPart('links', { links: { ...links, selected: null } }),
          w5: withPart('links', { links: null }),
        }),
        { links: linkTabs },
      ),
    ).toEqual({ w1: withPart('links', { links }) });
    expect(parseTabSets('not json', {})).toEqual({});
    expect(parseTabSets('[]', {})).toEqual({});
    expect(parseTabSets(null, {})).toEqual({});
  });

  it("reads each feature's fields of a set kept by part names from its own name only, and drops a set whose parts are not fields", () => {
    const open: TabSetPart = { valid: (kept) => kept['open'] === undefined || typeof kept['open'] === 'boolean', keep: () => ({}), restore: () => {} };
    const named = { side: 'diff', tab: 'conversation', parts: { first: { open: true }, second: { open: 'yes' } } };

    // `second`'s fields are refused by `first`'s part only when they are read as its own.
    expect(parseTabSets(JSON.stringify({ w1: named }), { first: open })).toEqual({ w1: named });
    expect(parseTabSets(JSON.stringify({ w1: named }), { second: open })).toEqual({});
    // A part with no fields kept reads as none.
    expect(parseTabSets(JSON.stringify({ w1: named }), { third: open })).toEqual({ w1: named });
    expect(parseTabSets(JSON.stringify({ w1: { ...named, parts: [] }, w2: { ...named, parts: { first: true } } }), { first: open })).toEqual({});
  });

  /** A tab choice and two features' parts that record what they are asked, over this test's local storage. */
  const build = () => {
    const calls: string[] = [];
    const now = { chosen: { side: 'diff', tab: 'conversation' } as ChosenTabs, open: true, files: ['a.ts'] };
    const changes: TabSetPart = {
      valid: (fields) => fields['open'] === undefined || typeof fields['open'] === 'boolean',
      keep: () => (now.open ? { open: true } : {}),
      restore: (fields, workItemId) => void calls.push(`changes ${String(fields['open'])} for ${workItemId}`),
    };
    const files: TabSetPart = {
      valid: (fields) => Array.isArray(fields['files']),
      keep: () => ({ files: now.files }),
      restore: (fields, workItemId) => void calls.push(`files ${JSON.stringify(fields['files'])} for ${workItemId}`),
    };
    const choice = { kept: () => now.chosen, restore: (set: ChosenTabs) => void calls.push(`choice ${set.side} ${set.tab}`) };
    const kept = tabSets({ storage: deviceStorage(() => localStorage), choice, parts: { changes, files } });

    return { calls, now, kept, stored: () => JSON.parse(localStorage.getItem('switchboard.tabs') ?? 'null') as unknown };
  };

  it("keeps each feature's fields under its name, none for a part that keeps nothing, and puts them back before the tabs chosen", () => {
    const { calls, now, kept, stored } = build();

    kept.keep(1);
    now.open = false;
    now.chosen = { side: 'history', tab: 'conversation' };
    kept.keep(2);
    expect(stored()).toEqual({
      w1: { side: 'diff', tab: 'conversation', parts: { changes: { open: true }, files: { files: ['a.ts'] } } },
      w2: { side: 'history', tab: 'conversation', parts: { files: { files: ['a.ts'] } } },
    });

    kept.restore(1);
    kept.restore(2);
    // A work item with none kept, or none open, puts nothing back.
    kept.restore(3);
    kept.restore(null);
    expect(calls).toEqual(['changes true for 1', 'files ["a.ts"] for 1', 'choice diff conversation', 'changes undefined for 2', 'files ["a.ts"] for 2', 'choice history conversation']);
  });

  it('ignores a set kept without part names, as none kept, and keeps the named form over it', () => {
    localStorage.setItem('switchboard.tabs', JSON.stringify({ w4: { side: 'diff', tab: 'conversation', open: true, files: ['b.ts'] } }));

    const { calls, now, kept, stored } = build();

    kept.restore(4);
    expect(calls).toEqual([]);
    now.chosen = { side: 'history', tab: 'conversation' };
    kept.keep(4);
    expect(stored()).toEqual({ w4: { side: 'history', tab: 'conversation', parts: { changes: { open: true }, files: { files: ['a.ts'] } } } });
    kept.restore(4);
    expect(calls).toEqual(['changes true for 4', 'files ["a.ts"] for 4', 'choice history conversation']);
  });

  it("adds a work item's set to what the device's other pages kept since", () => {
    const { kept, stored } = build();
    const other = { side: 'console', tab: 'conversation', parts: { files: { files: [] } } };

    kept.keep(1);
    // Another page of this device keeps a work item's tabs meanwhile.
    localStorage.setItem('switchboard.tabs', JSON.stringify({ ...(stored() as object), w2: other }));
    kept.keep(3);
    expect(Object.keys(stored() as object)).toEqual(['w1', 'w2', 'w3']);
    expect((stored() as Record<string, unknown>)['w2']).toEqual(other);

  });

  it('keeps the sets itself while local storage keeps none and refuses them', () => {
    const setItem = Storage.prototype.setItem;

    Storage.prototype.setItem = () => {
      throw new DOMException('Quota exceeded.', 'QuotaExceededError');
    };

    try {
      const { calls, now, kept, stored } = build();

      kept.keep(5);
      now.files = [];
      kept.keep(6);
      expect(stored()).toBeNull();
      kept.restore(5);
      kept.restore(6);
      expect(calls).toEqual(['changes true for 5', 'files ["a.ts"] for 5', 'choice diff conversation', 'changes true for 6', 'files [] for 6', 'choice diff conversation']);
    } finally {
      Storage.prototype.setItem = setItem;
    }
  });
});
