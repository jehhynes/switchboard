import { expect, it, vi } from 'vitest';
import type { PageDeps } from '../shell/pageFeatures.js';
import { frameLink } from '../tabs/linkTab.js';

/** What the entry file started the page with. */
const started = vi.hoisted(() => [] as PageDeps[]);

vi.mock('../main.js', () => ({
  startPage: (_root: HTMLElement, deps: PageDeps) => (started.push(deps), { state: () => null, close: () => {} }),
  loadMermaid: async () => false,
  loadDiff: async () => null,
}));

it("starts the page with GitHub's link kinds, so a link tab names a pull request or an issue by its number", async () => {
  // jsdom has no EventSource; the mocked page never opens one.
  vi.stubGlobal('EventSource', class {});
  await import('../entry.js');

  expect(started).toHaveLength(1);
  const kinds = started[0]!.linkKinds;

  expect([frameLink(kinds, 'https://github.com/o/r/pull/63/files', 'Fix').label, frameLink(kinds, 'https://github.com/o/r/issues/5', 'Bug').label, frameLink(kinds, 'https://example.com/a', 'Docs').label]).toEqual(['#63', '#5', 'Docs']);
});
