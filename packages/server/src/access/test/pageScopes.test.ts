import { describe, expect, it } from 'vitest';
import { keyedChanges } from '../../changes/test/keyed.js';
import { SELECT } from '@volant/shared/routes/selectionRoutes';
import { declared } from '../../routes/test/declared.js';
import { checkScope, PageScopes } from '../pageScopes.js';
import type { PageScope, ScopeSource } from '../pageScopes.js';
import { selectRoute } from '../select.js';

describe('checkScope', () => {
  const shown: PageScope = { kind: 'page', key: 'p', folder: null, title: 'T', scopeGen: 2, workItemId: 1, cwd: 'D:/w1', sessionId: 's1' };

  function source(scope: PageScope | null, known = true, sessions = ['s1']) {
    const now = { scope, known, sessions };
    const read: ScopeSource = { isPage: () => now.known, scope: () => (now.known ? now.scope : null), storedSession: (_, id) => (now.sessions.at(-1) === id ? 'current' : now.sessions.includes(id) ? 'earlier' : null) };

    return { now, read };
  }

  it('says which scope fact failed: a key no page holds, a page with nothing open, another work item or session, or a stale generation', () => {
    expect(checkScope(source(null, false).read, 'p', 'work-item', {})).toEqual({ status: 403, body: { error: "This page's connection to the server ended, so that was not done. Try again once it reconnects, or reload the page.", code: 'page-closed' } });
    expect(checkScope(source(null).read, 'p', 'work-item', {})).toEqual({ status: 403, body: { error: 'This page has no work item open, so that was not done. Open one and try again.', code: 'out-of-scope' } });
    expect(checkScope(source(shown).read, 'p', 'work-item', { sessionId: 's2' })).toEqual({ status: 403, body: { error: 'This page now shows another work item or session, so that was not done. Check what it shows and try again.', code: 'out-of-scope' } });
    expect(checkScope(source(shown).read, 'p', 'work-item', { workItemId: 2 })).toMatchObject({ status: 403, body: { code: 'out-of-scope' } });
    expect(checkScope(source(shown).read, 'p', 'work-item', { scopeGen: 1 })).toEqual({ status: 409, body: { error: 'You switched to another session, so that was not done. Try again.', code: 'scope-changed' } });
    // An upload's query gives the generation as digits.
    expect(checkScope(source(shown).read, 'p', 'work-item', { scopeGen: '2' })).toMatchObject({ workItemId: 1, sessionId: 's1' });
  });

  it("refuses a session route for a work item with no session, an earlier session or a session the store no longer has, and gives the shown session", () => {
    expect(checkScope(source({ ...shown, sessionId: null }).read, 'p', 'session', {})).toEqual({ status: 409, body: { error: 'No session has started yet.' } });
    expect(checkScope(source({ ...shown, earlier: true }).read, 'p', 'session', {})).toEqual({ status: 409, body: { error: 'This is an earlier session of the work item, shown read-only.' } });
    expect(checkScope(source(shown, true, []).read, 'p', 'session', {})).toEqual({ status: 409, body: { error: 'No session has started yet.' } });
    expect(checkScope(source(shown, true, []).read, 'p', 'session', { sessionId: 's1' })).toMatchObject({ status: 403, body: { code: 'out-of-scope' } });
    // A work-item route takes an earlier session, which it reads.
    expect(checkScope(source({ ...shown, earlier: true }).read, 'p', 'work-item', { sessionId: 's1' })).toMatchObject({ sessionId: 's1' });
    expect(checkScope(source(shown).read, 'p', 'session', {})).toMatchObject({ workItemId: 1, sessionId: 's1' });
  });

  it('lets a route that takes a reply act on an earlier session the page shows only while it takes one, also once the reply made it current', () => {
    const earlier: PageScope = { ...shown, sessionId: 's1', earlier: true };
    const replies = new Set(['s1']);
    const { now, read } = source(earlier, true, ['s1', 's2']);
    const replying: ScopeSource = { ...read, repliable: (id) => replies.has(id) };
    const refused = { status: 409, body: { error: 'This is an earlier session of the work item, shown read-only.' } };

    const scope = checkScope(replying, 'p', 'session', { sessionId: 's1' }, true);

    expect(scope).toMatchObject({ workItemId: 1, sessionId: 's1', earlier: true });
    // Routes that take no reply, such as Resume, still refuse it.
    expect(checkScope(replying, 'p', 'session', {})).toEqual(refused);
    // A setup session, or one whose view takes no message, stays read-only for every route.
    replies.clear();
    expect(checkScope(replying, 'p', 'session', {}, true)).toEqual(refused);
    expect('recheck' in scope && scope.recheck()).toEqual(refused);
    replies.add('s1');
    expect('recheck' in scope && scope.recheck()).toBeNull();
    // The pick made it the work item's session before the page's scope followed.
    now.sessions = ['s2', 's1'];
    expect(checkScope(replying, 'p', 'session', {}, true)).toMatchObject({ sessionId: 's1' });
    expect('recheck' in scope && scope.recheck()).toBeNull();
  });

  it('rechecks a route that names its session in full, so a page that moved is refused 403, and any other by its work item, folder and generation', () => {
    const named = source(shown);
    const bySession = checkScope(named.read, 'p', 'session', { sessionId: 's1', scopeGen: 2 });
    const unnamed = source(shown);
    const byItem = checkScope(unnamed.read, 'p', 'work-item', { scopeGen: 2 });

    if (!('recheck' in bySession) || !('recheck' in byItem)) {
      throw new Error('Expected both checks to pass.');
    }

    expect(bySession.recheck()).toBeNull();
    expect(byItem.recheck()).toBeNull();
    // A worktree linked while git read moves what the tabs read, so the read is followed.
    unnamed.now.scope = { ...shown, worktree: 'D:/wt' };
    expect(byItem.recheck()).toMatchObject({ status: 409, body: { code: 'scope-changed' } });
    expect(byItem.follow()).toMatchObject({ workItemId: 1, worktree: 'D:/wt' });
    named.now.scope = { ...shown, sessionId: 's2', scopeGen: 3 };
    unnamed.now.scope = { ...shown, cwd: 'D:/w2' };
    expect(bySession.recheck()).toMatchObject({ status: 403, body: { code: 'out-of-scope' } });
    expect(byItem.recheck()).toMatchObject({ status: 409, body: { code: 'scope-changed' } });
    // The same work item in its new folder is followed; another work item is not.
    expect(byItem.follow()).toMatchObject({ workItemId: 1, cwd: 'D:/w2' });
    unnamed.now.scope = { ...shown, workItemId: 2 };
    expect(byItem.follow()).toMatchObject({ status: 409, body: { code: 'scope-changed' } });
    unnamed.now.known = false;
    expect(byItem.recheck()).toMatchObject({ status: 409, body: { code: 'scope-changed' } });
  });

  it('rechecks an unnamed session route against the stored sessions as the entry check does: none started, or a newer one started', () => {
    const gone = source(shown);
    const newer = source(shown);
    const fromGone = checkScope(gone.read, 'p', 'session', {});
    const fromNewer = checkScope(newer.read, 'p', 'session', {});

    if (!('recheck' in fromGone) || !('recheck' in fromNewer)) {
      throw new Error('Expected both checks to pass.');
    }

    gone.now.sessions = [];
    newer.now.sessions = ['s1', 's2'];
    expect(fromGone.recheck()).toEqual(checkScope(gone.read, 'p', 'session', {}));
    expect(fromGone.recheck()).toEqual({ status: 409, body: { error: 'No session has started yet.' } });
    expect(fromNewer.recheck()).toEqual(checkScope(newer.read, 'p', 'session', {}));
    expect(fromNewer.recheck()).toMatchObject({ status: 409, body: { code: 'scope-changed' } });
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
    expect(await keyedChanges({ isPage: (one) => scopes.isPage(one), scope: (one) => scopes.scope(one) }).changes(key)).toEqual({ status: 409, body: { error: 'This conversation has no folder yet.' } });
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
    const route = selectRoute(scopes, (keys: string[]) => changed.push(keys));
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
    expect(await select(key, { workItemId: 9 })).toEqual({ status: 403, body: { error: 'Volant Code has no such work item, or that session is not one of its sessions.' } });
    expect(await select(key, { workItemId: 1, sessionId: 's2' })).toEqual({ status: 403, body: { error: 'Volant Code has no such work item, or that session is not one of its sessions.' } });
    expect(scopes.scope(key)).toBeNull();
    // A page's key ends with its stream.
    scopes.close(key);
    expect(await select(key, { workItemId: 1 })).toMatchObject({ status: 403, body: { code: 'page-closed' } });
    expect(changed).toEqual([]);
  });

  it('follows an earlier session the page shows that a reply made current: the pin clears and the page is told, under a new generation', async () => {
    let order = ['s2', 's3'];
    const scopes = new PageScopes({ store: { workItem: (id) => ({ id, ticketId: id, status: 'running' }), ticket: (id) => ({ title: `Issue ${id}`, repoRoot: '' }), sessionsFor: () => order.map((id) => ({ id, cwd: 'D:/w2' })) as never } });
    const key = scopes.openPage();

    scopes.select(key, 2, 's2');
    const before = scopes.scope(key)!;

    expect(before).toMatchObject({ sessionId: 's2', earlier: true });
    expect(scopes.update({ workItems: [] } as never)).toEqual([]);
    order = ['s3', 's2'];
    expect(scopes.update({ workItems: [] } as never)).toEqual([key]);
    expect(scopes.scope(key)).toMatchObject({ sessionId: 's2', scopeGen: before.scopeGen + 1 });
    expect(scopes.scope(key)!.earlier).toBeUndefined();
  });
});
