import { describe, expect, it } from 'vitest';
import { EMPTY } from '../../shell/pageState.js';
import type { PageState } from '../../shell/pageState.js';
import { Store } from '../../shell/store.js';
import { scope, session } from '../../test/pageFixtures.js';
import { composerInput } from '../composerInput.js';
import { composerList } from '../composerList.js';

const timers = { fetch: () => Promise.reject(new Error('No reads here.')), setTimeout: (run: () => void, ms: number) => setTimeout(run, ms), clearTimeout: (timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>) };

/** A `/` list over the session shown, its commands' answer held until the test gives it; `chosen` counts the page's choices of a work item or session. */
function start() {
  const page = { state: { ...EMPTY, key: 'pk', connected: true, scope, session: session() } as PageState };
  let chosen = 0;
  let answer!: (commands: Array<{ name: string; description: string }>) => void;
  const list = composerList(
    new Store(),
    { requests: timers as never, callRoute: (() => new Promise((resolve) => (answer = (commands) => resolve({ value: { commands } })))) as never },
    { scope: () => page.state.scope, session: () => page.state.session },
    { key: () => page.state.key },
    { choice: () => chosen, latest: (one) => one === chosen },
    composerInput(),
  );

  return { list, page, answer: (commands: Array<{ name: string; description: string }>) => answer(commands), choose: () => (chosen += 1) };
}

describe('the composer list', () => {
  it('shows the commands asked for while the page still shows what they were asked for', async () => {
    const { list, answer } = start();
    const asked = list.follow('/re', 3, false);

    answer([{ name: 'review', description: 'Review it' }]);
    await asked;
    expect(list.shown()).toMatchObject({ list: { kind: 'commands', items: [{ name: 'review', description: 'Review it' }] }, active: 0 });
  });

  it('leaves an answer that comes after the page chose another work item or session, at the same scope', async () => {
    const { list, answer, choose } = start();
    const asked = list.follow('/re', 3, false);

    choose();
    answer([{ name: 'review', description: 'Review it' }]);
    await asked;
    expect(list.shown()).toBeNull();
  });

  it('leaves an answer that comes after the page moved to another scope', async () => {
    const { list, page, answer } = start();
    const asked = list.follow('/re', 3, false);

    page.state = { ...page.state, scope: { ...scope, scopeGen: 4 } };
    answer([{ name: 'review', description: 'Review it' }]);
    await asked;
    expect(list.shown()).toBeNull();
  });
});
