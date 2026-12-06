import { afterEach, describe, expect, it, vi } from 'vitest';
import { newDraftOf } from '../drafts.js';
import type { NewDraft } from '../newDraft.js';
import { newSessionDraft } from '../newSessionDraft.js';

afterEach(() => {
  localStorage.clear();
});

describe('New session in this work item…', () => {
  it('keeps a newer draft of the work item when an older send succeeds after it', async () => {
    const view: { newDraft: NewDraft | null } = { newDraft: null };
    let text = 'First message';
    let opIds = 0;
    let answer!: (value: { value: { workItemId: number; sessionId: string } }) => void;
    const scope = { workItemId: 1, scopeGen: 1 };
    const drafts = newSessionDraft({
      view,
      page: () => ({ connected: true, scope, session: null }) as never,
      selection: { choice: () => 0, latest: () => true, followCurrent: () => {} },
      wanted: () => 1,
      callRoute: async () => ({ value: { defaultProvider: 'claude', providers: [{ id: 'claude', label: 'Claude', icon: 'claude' }], models: { claude: '' }, modelChoices: { claude: [] } } }) as never,
      callRetrying: () => new Promise((resolve) => (answer = resolve as typeof answer)) as never,
      newOp: () => `op${++opIds}`,
      text: () => text,
      restoreBox: () => {},
      showError: () => {},
      draw: () => {},
    });

    drafts.start(1);
    const sent = drafts.send();

    // While the first draft's send waits, the operator opens another draft in the same work item and types in it.
    drafts.start(1);
    text = 'Second message';
    drafts.keep();
    // The providers' answer, which presets the newer draft's provider, arrives before the send's.
    await vi.waitFor(() => expect(newDraftOf(1)).toEqual({ provider: 'claude', text: 'Second message', opId: 'op2' }));
    answer({ value: { workItemId: 1, sessionId: 's2' } });
    await sent;

    expect(newDraftOf(1)).toEqual({ provider: 'claude', text: 'Second message', opId: 'op2' });

    // The newer draft's own send drops it.
    const second = drafts.send();

    answer({ value: { workItemId: 1, sessionId: 's3' } });
    await second;
    expect(newDraftOf(1)).toBeUndefined();
    expect(view.newDraft).toBeNull();
  });
});
