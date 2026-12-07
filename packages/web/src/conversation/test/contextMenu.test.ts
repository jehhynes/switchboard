import { createRef } from 'preact';
import { afterEach, describe, expect, it } from 'vitest';
import { EMPTY } from '../../shell/pageState.js';
import type { PageState } from '../../shell/pageState.js';
import { Store } from '../../shell/store.js';
import { scope, session } from '../../test/pageFixtures.js';
import { contextMenu } from '../contextMenu.js';

const details = { provider: 'claude', model: 'opus', effort: null, parts: null, compacted: null, windows: null, usageNote: '', limit: null };
let closing = new AbortController();

afterEach(() => {
  closing.abort();
  closing = new AbortController();
});

/** The meter's menu over the session shown, the details' answer held until the test gives it. */
function start() {
  const page = { state: { ...EMPTY, key: 'pk', connected: true, scope, session: session() } as PageState };
  let answer!: () => void;
  const menu = contextMenu(
    new Store(),
    { callRoute: (() => new Promise((resolve) => (answer = () => resolve({ value: { details } })))) as never, newOp: () => 'op' },
    { scope: () => page.state.scope, session: () => page.state.session },
    { key: () => page.state.key, connected: () => page.state.connected },
    createRef(),
    closing.signal,
  );
  const meter = () => menu.meter(true, () => {})!;

  return { menu, meter, page, answer: () => answer() };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe("the context meter's menu", () => {
  it('shows the details read for the scope and session the page shows', async () => {
    const { meter, answer } = start();

    meter().actions.toggle();
    meter().actions.details();
    expect(meter().details).toEqual({ state: 'loading' });
    answer();
    await flush();
    expect(meter().details).toEqual({ state: 'shown', details });
  });

  it('shows no details asked for another scope of the work item, whether they came before or after the page moved to it', async () => {
    const { meter, page, answer } = start();

    meter().actions.toggle();
    meter().actions.details();
    // A reconnect: the same work item and session at a new scope generation, before the details come.
    page.state = { ...page.state, scope: { ...scope, scopeGen: 4 } };
    answer();
    await flush();
    expect(meter().details).toEqual({ state: 'none' });

    // Asked again at this scope, they show; at the next scope they do not, with no draw of the page between.
    meter().actions.details();
    answer();
    await flush();
    expect(meter().details).toEqual({ state: 'shown', details });
    page.state = { ...page.state, scope: { ...scope, scopeGen: 5 } };
    expect(meter().details).toEqual({ state: 'none' });
    expect(meter().menu).toBe('open');
  });
});
