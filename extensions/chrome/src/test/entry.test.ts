import { expect, it, vi } from 'vitest';
import type { LinkKinds } from '@switchboard/domain/links/linkKinds';
import { tabKind } from '../tab-group/tabs.js';

/** The link kinds the entry file started the tab group with. */
const started = vi.hoisted(() => [] as LinkKinds[]);

vi.mock('../background.js', () => ({ startBackground: () => new Promise(() => {}) }));
vi.mock('../external.js', () => ({ startExternal: (_routes: unknown, linkKinds: LinkKinds) => void started.push(linkKinds) }));

it("starts the tab group with GitHub's link kinds, so a pull request and an issue each have their own tab", async () => {
  await import('../entry.js');

  expect(started).toHaveLength(1);
  expect(['https://github.com/o/r/pull/7/files', 'https://github.com/o/r/issues/1', 'https://github.com/o/r/issues'].map((url) => tabKind(started[0]!, url))).toEqual(['github-pull-request', 'github-issue', 'github.com/o']);
});
