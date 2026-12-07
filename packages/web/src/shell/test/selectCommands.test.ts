import { describe, expect, it } from 'vitest';
import type { ScopeView } from '@switchboard/protocol';
import { scope } from '../../test/pageFixtures.js';
import { pageLayout } from '../pageLayout.js';
import { selectCommands } from '../selectCommands.js';
import { Store } from '../store.js';
import type { SelectingDeps } from '../selectCommands.js';

/** The commands over recorded parts: `shown` is the scope the page shows, `phone` and `wide` its layout, `flushing` the comments still waiting. */
const setup = (options: { shown?: ScopeView | null; phone?: boolean; wide?: boolean; list?: boolean; wanted?: number | null; flushing?: Promise<unknown> | null; later?: boolean } = {}) => {
  const calls: string[] = [];
  const entries: Array<{ how: string; state: unknown; url: string }> = [];
  const layout = pageLayout(new Store(), document.createElement('div'), () => options.phone === true);

  layout.chooseList(options.list ?? false);
  const history = {
    state: null as unknown,
    replaceState: (state: unknown, _unused: string, url?: string | URL | null) => {
      history.state = state;
      entries.push({ how: 'replace', state, url: String(url) });
    },
    pushState: (state: unknown, _unused: string, url?: string | URL | null) => {
      history.state = state;
      entries.push({ how: 'push', state, url: String(url) });
    },
  };
  const deps: SelectingDeps = {
    selection: {
      next: () => 7,
      latest: (token) => token === 7 && options.later !== true,
      choose: (target, placeholder) => void calls.push(`choose ${target.workItemId} ${target.sessionId} ${placeholder}`),
      chooseSession: (target) => void calls.push(`chooseSession ${target.workItemId} ${target.sessionId}`),
      ask: () => void calls.push('ask'),
      settle: () => void calls.push('settle'),
      wanted: () => (options.wanted === undefined ? 1 : options.wanted),
    },
    scope: () => (options.shown === undefined ? scope : options.shown),
    rowControl: { take: () => (calls.push('take'), null) },
    tabs: { fold: () => void calls.push('fold') },
    layout,
    toast: { clear: (tone) => void calls.push(`clear ${tone}`) },
    moments: { chosen: { announce: () => void calls.push('chosen') } },
    history,
    phone: () => options.phone === true,
    wide: () => options.wide === true,
    keepScroll: () => void calls.push('keepScroll'),
    rememberTabs: () => void calls.push('rememberTabs'),
    draw: () => void calls.push('draw'),
    parts: () => ({
      list: {
        focusRow: (key) => void calls.push(`focusRow ${key}`),
        waitsForFocus: () => false,
        closeRowMenus: () => void calls.push('closeRowMenus'),
        cancelDialog: () => void calls.push('cancelDialog'),
        drawer: { close: () => void calls.push('closeDrawer') },
      },
      links: { selected: (workItemId) => void calls.push(`selected ${workItemId}`), pool: { end: () => void calls.push('endPool') } },
      composer: { leave: () => void calls.push('leave') },
      interactions: { leave: () => options.flushing ?? null },
      cards: { drop: () => void calls.push('drop') },
    }),
  };

  return { commands: selectCommands(deps), calls, entries, layout, history };
};

describe('the selection commands', () => {
  it("keep the work item left's places and tabs before the selection takes another, then draw, and show its Chat tab again where the tabs fold", async () => {
    const other = setup({ wide: true });

    await other.commands.select(2);
    expect(other.calls).toEqual(['drop', 'selected 2', 'focusRow item:2', 'take', 'closeRowMenus', 'keepScroll', 'rememberTabs', 'endPool', 'closeDrawer', 'choose 2 null true', 'clear warning', 'leave', 'chosen', 'settle', 'cancelDialog', 'draw']);
    expect(other.layout.listChosen()).toBe(false);
    expect(other.entries).toEqual([{ how: 'replace', state: null, url: '#w=2' }]);

    const same = setup({ wide: false });

    await same.commands.select(1);
    expect(same.calls.slice(-4)).toEqual(['fold', 'settle', 'cancelDialog', 'draw']);
    expect(same.calls).toContain('choose 1 null false');
  });

  it("adds a phone's conversation as a history entry over the list's, and keeps a control's select behind the phone's list there", async () => {
    const phone = setup({ phone: true, list: true });

    await phone.commands.select(2);
    expect(phone.entries).toEqual([
      { how: 'replace', state: null, url: '#list' },
      { how: 'push', state: { switchboardConversation: true }, url: '#w=2' },
    ]);
    expect(phone.layout.listChosen()).toBe(false);

    const behind = setup({ phone: true, list: true });

    await behind.commands.select(2, null, true);
    expect(behind.entries).toEqual([]);
    expect(behind.layout.listChosen()).toBe(true);
    // In place: the drawer stays and the placeholder does not cover the list.
    expect(behind.calls).not.toContain('closeDrawer');
    expect(behind.calls).toContain('choose 2 null false');
  });

  it('send the comments still waiting first, and leave the choice to a later one made meanwhile', async () => {
    let sent = (): void => undefined;
    const waited = setup({ flushing: new Promise<void>((resolve) => (sent = resolve)) });
    const selected = waited.commands.select(2);

    // Nothing moves while the comments are on their way.
    await Promise.resolve();
    expect(waited.calls).toEqual(['drop']);
    expect(waited.entries).toEqual([]);
    sent();
    await selected;
    expect(waited.calls).toContain('choose 2 null true');
    expect(waited.entries).toEqual([{ how: 'replace', state: null, url: '#w=2' }]);

    const overtaken = setup({ flushing: Promise.resolve(), later: true });

    await overtaken.commands.select(2);
    await overtaken.commands.openSession(1, 's0');
    expect(overtaken.calls).toEqual(['drop', 'drop']);
  });

  it('show a session of the shown work item under its head, keeping its tabs and places', async () => {
    const { commands, calls } = setup();

    await commands.openSession(1, 's0');
    expect(calls).toEqual(['drop', 'closeRowMenus', 'endPool', 'leave', 'clear warning', 'chooseSession 1 s0', 'ask', 'draw']);
  });
});
