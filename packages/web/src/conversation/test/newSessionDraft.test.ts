import { afterEach, describe, expect, it, vi } from 'vitest';
import { newDraftOf } from '../drafts.js';
import { Store } from '../../shell/store.js';
import { newSessionDraft } from '../newSessionDraft.js';

afterEach(() => {
  localStorage.clear();
});

describe('New session in this work item…', () => {
  it('keeps a newer draft of the work item when an older send succeeds after it', async () => {
    let text = 'First message';
    let opIds = 0;
    let answer!: (value: { value: { workItemId: number; sessionId: string } }) => void;
    const scope = { workItemId: 1, scopeGen: 1 };
    const drafts = newSessionDraft(
      new Store(),
      {
        callRoute: async () => ({ value: { defaultProvider: 'claude', providers: [{ id: 'claude', label: 'Claude', icon: 'claude' }], models: { claude: '' }, modelChoices: { claude: [] } } }) as never,
        callRetrying: () => new Promise((resolve) => (answer = resolve as typeof answer)) as never,
        newOp: () => `op${++opIds}`,
      },
      { scope: () => scope as never, session: () => null },
      { connected: () => true },
      { choice: () => 0, latest: () => true, followCurrent: () => {}, wanted: () => 1 },
    );

    drafts.start(1, () => text);
    const sent = drafts.send(text);

    // While the first draft's send waits, the operator opens another draft in the same work item and types in it.
    drafts.start(1, () => text);
    text = 'Second message';
    drafts.keep(text);
    // The providers' answer, which presets the newer draft's provider, arrives before the send's.
    await vi.waitFor(() => expect(newDraftOf(1)).toEqual({ provider: 'claude', model: '', otherModel: '', text: 'Second message', opId: 'op2' }));
    answer({ value: { workItemId: 1, sessionId: 's2' } });
    await sent;

    expect(newDraftOf(1)).toEqual({ provider: 'claude', model: '', otherModel: '', text: 'Second message', opId: 'op2' });

    // The newer draft's own send drops it.
    const second = drafts.send(text);

    answer({ value: { workItemId: 1, sessionId: 's3' } });
    await second;
    expect(newDraftOf(1)).toBeUndefined();
    expect(drafts.get()).toBeNull();
  });
});
