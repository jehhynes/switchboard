import { describe, expect, it } from 'vitest';
import { PageChanges } from '../../changes/changes.js';
import { PageScopes, refusal } from '../pageScopes.js';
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
