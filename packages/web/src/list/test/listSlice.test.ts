import { describe, expect, it } from 'vitest';
import type { PageHeader } from '@volant/shared/routes/listHeaderRoutes';
import type { ScopeView } from '@volant/shared/routes/selectionRoutes';
import { Store } from '../../shell/store.js';
import { listSlice } from '../listSlice.js';
import { GITHUB_ICON, listGroup, listRow, scope } from '../../test/pageFixtures.js';

const header = (icon = GITHUB_ICON): PageHeader => ({ notices: [], sources: [{ kind: 'github', icon, enabled: true, title: 'GitHub', sources: [] }], repos: [], primaryRepo: '', schedules: [], autoStart: true, providers: [] });
const vsCode = { label: 'Open in VS Code', icon: 'vscode' };
const notes = { label: 'notes.md', icon: 'file', file: 'D:/w/notes.md' };

describe('the list slice', () => {
  it("gives the selected work item's row, a row by its key and whether the selected one is in Ready for review", () => {
    let shown: ScopeView | null = null;
    const list = listSlice(new Store(), { local: () => true }, { scope: () => shown });
    const ready = listRow(1);
    const other = listRow(2);

    list.apply({ type: 'hello', key: 'k', groups: [listGroup('review', [ready]), listGroup('working', [other])], header: header(), scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] });
    expect(list.row()).toBeNull();
    expect(list.review()).toBe(false);
    shown = scope;
    expect(list.row()).toBe(ready);
    expect(list.review()).toBe(true);
    shown = { ...scope, workItemId: 2 };
    expect(list.row()).toBe(other);
    expect(list.review()).toBe(false);
    shown = { ...scope, workItemId: 3 };
    expect(list.row()).toBeNull();
    expect(list.rowByKey('item:2')).toBe(other);
    expect(list.rowByKey('item:3')).toBeNull();
  });

  it("keeps the header's icons through a list event without a header, and takes a new one", () => {
    const list = listSlice(new Store(), { local: () => true }, { scope: () => null });
    const changes: number[] = [];

    list.subscribe((next) => changes.push(next.groups.length));
    list.apply({ type: 'hello', key: 'k', groups: [], header: header(), scope: null, sessions: [], items: [], more: false, state: null, artifacts: [] });
    expect(list.icons()).toEqual({ github: GITHUB_ICON });
    list.apply({ type: 'list', groups: [listGroup('working', [listRow(1)])] });
    expect(list.icons()).toEqual({ github: GITHUB_ICON });
    expect(list.rowByKey('item:1')).not.toBeNull();
    list.apply({ type: 'list', groups: [], header: { ...header(), sources: [] } });
    expect(list.icons()).toEqual({});
    // Another event leaves the list as it was.
    list.apply({ type: 'scope', scope });
    expect(changes).toEqual([0, 1, 0]);
  });

  it("keeps a row's Open in VS Code on this computer's page only, and its files on every page", () => {
    const groups = [listGroup('working', [listRow(1, { opens: [vsCode, notes] })])];
    const local = listSlice(new Store(), { local: () => true }, { scope: () => null });
    const paired = listSlice(new Store(), { local: () => false }, { scope: () => null });

    local.apply({ type: 'list', groups });
    paired.apply({ type: 'list', groups });
    expect(local.rowByKey('item:1')?.opens).toEqual([vsCode, notes]);
    expect(paired.rowByKey('item:1')?.opens).toEqual([notes]);
  });
});
