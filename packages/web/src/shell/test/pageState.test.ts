import { describe, expect, it } from 'vitest';
import { applyDocuments, EMPTY } from '../pageState.js';
import { session, scope } from '../../test/pageFixtures.js';

describe('the page model', () => {
  it("keeps the tabs the server keeps for the selected work item, its kept tab and its closed artifacts, from its hello and a tabs event for it, with the opId it answers", () => {
    const closed = [{ path: 'chat/a.md', updatedAt: 1_000 }];
    let state = applyDocuments(EMPTY, { type: 'hello', key: 'k', groups: [], scope, sessions: [session()], items: [], more: false, state: null, artifacts: [], tabs: { tab: 'console', closed } }, null);

    expect(state.tabs).toEqual({ workItemId: 1, tab: 'console', closed });
    state = applyDocuments(state, { type: 'tabs', workItemId: 2, tabs: { tab: null, closed: [] } }, scope);
    expect(state.tabs).toEqual({ workItemId: 1, tab: 'console', closed });
    state = applyDocuments(state, { type: 'tabs', workItemId: 1, tabs: { tab: 'artifact:chat/a.md', closed: [] }, opId: 'op1' }, scope);
    expect(state.tabs).toEqual({ workItemId: 1, tab: 'artifact:chat/a.md', closed: [], opId: 'op1' });
    state = applyDocuments(state, { type: 'tabs', workItemId: 1, tabs: { tab: null, closed } }, scope);
    expect(state.tabs).toEqual({ workItemId: 1, tab: null, closed });
    // A hello with no tabs kept has no tab and none closed; one with no work item keeps none.
    expect(applyDocuments(state, { type: 'hello', scope, sessions: [], items: [], more: false, state: null, artifacts: [] }, scope).tabs).toEqual({ workItemId: 1, tab: null, closed: [] });
    expect(applyDocuments(state, { type: 'hello', scope: null, sessions: [], items: [], more: false, state: null, artifacts: [], tabs: { tab: null, closed } }, scope).tabs).toBeNull();
  });
});
