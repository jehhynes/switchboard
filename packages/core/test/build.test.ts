import { describe, expect, it } from 'vitest';
import { buildInOrder } from '../../../tools/build.mjs';

// The workspace graph in dependency order, cut down: hub takes web, the app takes hub and chrome.
const WORKSPACES = [
  { name: 'core', deps: [] },
  { name: 'web', deps: ['core'] },
  { name: 'chrome', deps: ['core'] },
  { name: 'hub', deps: ['core', 'web'] },
  { name: 'app', deps: ['hub', 'chrome'] },
];
describe('buildInOrder', () => {
  // Each start resolves when the test calls its `finish`.
  function builds() {
    const started: string[] = [];
    const finish = new Map<string, (code: number) => void>();
    const start = (w: { name: string }) => new Promise<number>((resolve) => { started.push(w.name); finish.set(w.name, resolve); });
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

    return { started, finish: async (name: string, code = 0) => { finish.get(name)!(code); await settle(); }, start, settle };
  }

  it('starts each build once its dependencies have built, and independent builds together', async () => {
    const b = builds();
    const run = buildInOrder(WORKSPACES, b.start);

    await b.settle();
    expect(b.started).toEqual(['core']);
    await b.finish('core');
    expect(b.started).toEqual(['core', 'web', 'chrome']);
    await b.finish('web');
    expect(b.started).toEqual(['core', 'web', 'chrome', 'hub']);
    await b.finish('hub');
    // The app waits for chrome as well as hub.
    expect(b.started).toHaveLength(4);
    await b.finish('chrome');
    await b.finish('app');
    expect(b.started).toEqual(['core', 'web', 'chrome', 'hub', 'app']);
    expect(await run).toEqual([]);
  });

  it('treats a dependency outside the build set as built', async () => {
    const b = builds();
    const run = buildInOrder(WORKSPACES.filter((w) => w.name === 'hub' || w.name === 'app'), b.start);

    await b.settle();
    expect(b.started).toEqual(['hub']);
    await b.finish('hub');
    await b.finish('app');
    expect(await run).toEqual([]);
  });

  it('starts no more builds after a failure and names those that failed or did not start', async () => {
    const b = builds();
    const run = buildInOrder(WORKSPACES, b.start);

    await b.settle();
    await b.finish('core');
    await b.finish('web', 2);
    // chrome was running; it finishes, and nothing else starts.
    await b.finish('chrome');
    expect(b.started).toEqual(['core', 'web', 'chrome']);
    expect(await run).toEqual(['web', 'hub', 'app']);
  });

  it('runs no more builds at once than the limit allows', async () => {
    const b = builds();
    const run = buildInOrder(WORKSPACES, b.start, { limit: 1 });

    await b.settle();
    await b.finish('core');
    expect(b.started).toEqual(['core', 'web']);
    await b.finish('web');
    // hub is ready too, but chrome came first.
    expect(b.started).toEqual(['core', 'web', 'chrome']);
    for (const name of ['chrome', 'hub', 'app']) await b.finish(name);
    expect(b.started).toEqual(['core', 'web', 'chrome', 'hub', 'app']);
    expect(await run).toEqual([]);
  });
});
