import { describe, expect, it } from 'vitest';
import { pullLinkOf } from '../src/stack.js';

describe('pullLinkOf', () => {
  it("takes the newest pull request link a session reported, over one the ticket's text mentions, as its canonical URL", () => {
    const link = (target: string, reportedAt: number, mentioned: boolean) => ({ id: reportedAt, ticketId: 1, label: '', target, reportedAt, mentioned });
    const store = {
      workItem: (id: number) => (id === 7 ? { ticketId: 1 } : null),
      linksFor: () => [link('https://github.com/o/r/pull/1', 30, true), link('https://github.com/o/r/pull/2', 10, false), link('https://github.com/O/R/pull/3/files', 20, false), link('https://github.com/o/r/issues/4', 40, false)],
    };

    expect(pullLinkOf(store, 7)).toBe('https://github.com/o/r/pull/3');
    expect(pullLinkOf(store, 8)).toBeNull();
  });
});
