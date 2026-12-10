import { describe, expect, it, vi } from 'vitest';
import type { CodeHost } from '@volant/domain/contract/codeHost';
import type { LinkState } from '@volant/domain/contract/linkKind';
import { FRESH_MS, LinkStates } from '../linkStates.js';

const PULL = 'https://github.com/o/r/pull/1';
const ISSUE = 'https://github.com/o/r/issues/2';

function setup(answers: Array<Record<string, LinkState> | string>, shown: string[] = [PULL, ISSUE]) {
  let now = 1_000_000;
  let active = true;
  const states = vi.fn(async (urls: readonly string[]): Promise<{ states: Record<string, LinkState>; unread: Record<string, string> }> => {
    const answer = answers.shift() ?? {};

    return typeof answer === 'string' ? { states: {}, unread: Object.fromEntries(urls.map((url) => [url, answer])) } : { states: answer, unread: {} };
  });
  const host: CodeHost = { label: 'GitHub', repositoryOf: (url) => (url.startsWith('https://github.com/') ? 'o/r' : null), stack: async () => ({ state: 'absent' }), states };
  const changed = vi.fn();
  const log = vi.fn();
  const links = new LinkStates({ codeHosts: [host], shown: () => shown, active: () => active, changed, now: () => now, log });

  return { links, states, changed, log, shown, advance: (ms: number) => (now += ms), close: () => (active = false) };
}

describe('LinkStates', () => {
  it('reads the shown links once, asks for a build when a state changed, and reads them again when stale', async () => {
    const { links, states, changed, advance } = setup([{ [PULL]: 'open', [ISSUE]: 'open' }, { [PULL]: 'merged', [ISSUE]: 'open' }]);

    await links.refresh();
    expect(states).toHaveBeenCalledWith([PULL, ISSUE]);
    expect(links.entries()).toEqual([
      [PULL, 'open'],
      [ISSUE, 'open'],
    ]);
    expect(changed).toHaveBeenCalledOnce();

    // Fresh: nothing is read.
    await links.refresh();
    expect(states).toHaveBeenCalledOnce();

    advance(FRESH_MS);
    await links.refresh();
    expect(links.entries()).toContainEqual([PULL, 'merged']);
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it('asks for no build when nothing changed, and reads nothing with no page open', async () => {
    const { links, states, changed, advance, close } = setup([{ [PULL]: 'open' }, { [PULL]: 'open' }]);

    await links.refresh();
    advance(FRESH_MS);
    await links.refresh();
    expect(changed).toHaveBeenCalledOnce();

    close();
    advance(FRESH_MS);
    await links.refresh();
    expect(states).toHaveBeenCalledTimes(2);
  });

  it('keeps the last states of links that cannot be read, logs why once and tries them again only once they are stale', async () => {
    const { links, states, log, advance } = setup([{ [PULL]: 'closed' }, 'API rate limit exceeded', { [PULL]: 'open' }]);

    await links.refresh();
    advance(FRESH_MS);
    await links.refresh();
    expect(log).toHaveBeenCalledExactlyOnceWith('Could not read link states from GitHub: API rate limit exceeded', 'warn');
    expect(links.entries()).toEqual([[PULL, 'closed']]);

    advance(FRESH_MS - 1);
    await links.refresh();
    expect(states).toHaveBeenCalledTimes(2);

    advance(1);
    await links.refresh();
    expect(links.entries()).toEqual([[PULL, 'open']]);
  });

  it('forgets a link no longer shown, and reads a link once more when called during a read', async () => {
    const { links, states, shown } = setup([{ [PULL]: 'open', [ISSUE]: 'open' }, { 'https://github.com/o/r/pull/3': 'draft' }]);
    const first = links.refresh();

    shown.splice(1, 1, 'https://github.com/o/r/pull/3');
    void links.refresh();
    await first;
    await vi.waitFor(() => expect(states).toHaveBeenCalledTimes(2));
    expect(states.mock.calls[1]![0]).toEqual(['https://github.com/o/r/pull/3']);
    await vi.waitFor(() => expect(links.entries()).toEqual([[PULL, 'open'], ['https://github.com/o/r/pull/3', 'draft']]));
  });
});
