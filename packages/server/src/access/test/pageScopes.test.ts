import { describe, expect, it } from 'vitest';
import { PageChanges } from '../../changes/changes.js';
import { SELECT } from '@switchboard/core/selectionRoutes';
import { declared } from '../../routes/test/declared.js';
import { PageScopes, refusal, selectRoute } from '../pageScopes.js';
import type { PageScope } from '../pageScopes.js';

describe('refusal', () => {
  const shown: PageScope = { kind: 'page', key: 'p', folder: null, title: 'T', scopeGen: 2, workItemId: 1, cwd: null, sessionId: 's1' };

  it('says which scope fact failed: a key no page holds, a page with nothing open, another session, or a stale generation', () => {
    expect(refusal({ known: false, scope: null }, 2, 's1')).toEqual({ status: 403, body: { error: "This page's connection to the server ended, so that was not done. Try again once it reconnects, or reload the page.", code: 'page-closed' } });
    expect(refusal({ known: true, scope: null }, 2, 's1')).toEqual({ status: 403, body: { error: 'This page has no work item open, so that was not done. Open one and try again.', code: 'out-of-scope' } });
    expect(refusal({ known: true, scope: shown }, 2, 's2')).toEqual({ status: 403, body: { error: 'This page now shows another work item or session, so that was not done. Check what it shows and try again.', code: 'out-of-scope' } });
    expect(refusal({ known: true, scope: shown }, 1, 's1')).toEqual({ status: 409, body: { error: "You switched to another session, so that was not done. Try again.", code: 'scope-changed' } });
    expect(refusal({ known: true, scope: shown }, 2, 's1')).toBeNull();
  });
});

describe('a page that selects a work item with no folder', () => {
  it('has no folder before a session or worktree when its ticket has no repository root, so Changes reads no folder', async () => {
    const scopes = new PageScopes({
      store: { workItem: (id) => (id === 1 ? { id, ticketId: 5, status: 'unstarted' } : null), ticket: () => ({ title: 'Issue', repoRoot: '' }), sessionsFor: () => [] },
      newKey: () => 'p1',
    });
    const key = scopes.openPage();

    expect(scopes.select(key, 1)).toBe(true);
    expect(scopes.scope(key)).toMatchObject({ folder: null, cwd: null });
    expect(await new PageChanges({ isPage: (one) => scopes.isPage(one), scope: (one) => scopes.scope(one) }).changes(key)).toEqual({ status: 409, body: { error: 'This conversation has no folder yet.' } });
  });
});

describe('the select route', () => {
  function setup() {
    let keys = 0;
    const scopes = new PageScopes({
      store: { workItem: (id) => (id === 1 || id === 2 ? { id, ticketId: id, status: 'unstarted' } : null), ticket: (id) => ({ title: `Issue ${id}`, repoRoot: '' }), sessionsFor: (id) => (id === 2 ? [{ id: 's2', cwd: 'D:/w2' }, { id: 's3', cwd: 'D:/w2' }] as never : []) },
      newKey: () => `p${++keys}`,
    });
    const changed: string[][] = [];
    const route = selectRoute(scopes, (keys) => changed.push(keys));
    const select = async (key: string, body: Record<string, unknown>) => declared(SELECT, await route.answer({ pageKey: key, scopeGen: 0, opId: 'o', ...body }, { key, remote: false }));

    return { scopes, changed, select };
  }

  it("selects any work item the store knows on the page, raising its scope generation, and tells the page's scope changed", async () => {
    const { scopes, changed, select } = setup();
    const key = scopes.openPage();

    expect(await select(key, { workItemId: 1 })).toEqual({ status: 200, body: { scopeGen: 1 } });
    expect(scopes.scope(key)).toMatchObject({ workItemId: 1, sessionId: null });
    // An earlier session of the work item, shown read-only.
    expect(await select(key, { workItemId: 2, sessionId: 's2' })).toEqual({ status: 200, body: { scopeGen: 2 } });
    expect(scopes.scope(key)).toMatchObject({ workItemId: 2, sessionId: 's2', earlier: true });
    expect(changed).toEqual([[key], [key]]);
  });

  it("refuses a key no page holds, a work item the store does not know and a session that is not the work item's, changing no scope", async () => {
    const { scopes, changed, select } = setup();
    const key = scopes.openPage();

    expect(await select('forged', { workItemId: 1 })).toEqual({ status: 403, body: { error: "This page's connection to the server ended, so that was not done. Try again once it reconnects, or reload the page.", code: 'page-closed' } });
    expect(await select(key, { workItemId: 9 })).toEqual({ status: 403, body: { error: 'Switchboard has no such work item, or that session is not one of its sessions.' } });
    expect(await select(key, { workItemId: 1, sessionId: 's2' })).toEqual({ status: 403, body: { error: 'Switchboard has no such work item, or that session is not one of its sessions.' } });
    expect(scopes.scope(key)).toBeNull();
    // A page's key ends with its stream.
    scopes.close(key);
    expect(await select(key, { workItemId: 1 })).toMatchObject({ status: 403, body: { code: 'page-closed' } });
    expect(changed).toEqual([]);
  });
});
