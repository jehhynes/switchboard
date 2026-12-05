import { describe, expect, it } from 'vitest';
import { refusal } from '../pageScopes.js';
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
