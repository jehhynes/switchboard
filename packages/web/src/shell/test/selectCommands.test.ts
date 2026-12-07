import { describe, expect, it } from 'vitest';
import type { ScopeView } from '@switchboard/protocol';
import { scope } from '../../test/pageFixtures.js';
import { pageLayout } from '../pageLayout.js';
import { selectCommands } from '../selectCommands.js';
import { selection as selectionSlice } from '../selection.js';
import type { Target } from '../selection.js';
import { Store } from '../store.js';

/**
 * The commands over the real selection and layout slices: `shown` is the scope the page shows, `phone` and `wide` its layout, `wanted` the work
 * item asked for before (1 unless given), `list` the operator's choice of the list over it, and `flushing` the comments still waiting. `done`
 * records what the parts did, with the work item the selection asked for when the page kept its places and tabs and when it drew.
 */
const setup = (options: { shown?: ScopeView | null; phone?: boolean; wide?: boolean; list?: boolean; wanted?: number | null; flushing?: Promise<unknown> | null } = {}) => {
  const store = new Store();
  const sent: Target[] = [];
  const shown = options.shown === undefined ? scope : options.shown;
  const selection = selectionSlice(store, {
    key: () => 'k',
    shown: () => (shown?.workItemId == null ? null : { workItemId: shown.workItemId, sessionId: null }),
    send: (target) => {
      sent.push(target);
      return new Promise(() => undefined);
    },
    answered: () => undefined,
  });
  const layout = pageLayout(store, document.createElement('div'), selection, () => options.phone === true);
  const wanted = options.wanted === undefined ? 1 : options.wanted;

  if (wanted !== null) selection.choose({ workItemId: wanted, sessionId: null }, false);
  layout.chooseList(options.list ?? false);
  const done: string[] = [];
  const entries: Array<{ how: string; state: unknown; url: string }> = [];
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
  const commands = selectCommands(
    { history, toast: { clear: (tone) => void done.push(`clear ${tone}`) } },
    {
      selection,
      session: { scope: () => shown },
      rowControl: { take: () => (done.push('take'), null) },
      tabs: { fold: () => void done.push('fold') },
      layout: { listing: layout.listing, chooseList: layout.chooseList, wide: () => options.wide === true },
      parts: () => ({
        list: {
          focusRow: (key) => void done.push(`focusRow ${key}`),
          waitsForFocus: () => false,
          closeRowMenus: () => void done.push('closeRowMenus'),
          cancelDialog: () => void done.push('cancelDialog'),
          drawer: { close: () => void done.push('closeDrawer') },
        },
        links: { selected: (workItemId) => void done.push(`selected ${workItemId}`), pool: { end: () => void done.push('endPool') } },
        composer: { leave: () => void done.push('leave') },
        interactions: { leave: () => options.flushing ?? null },
        cards: { drop: () => void done.push('drop') },
      }),
    },
    {
      keepScroll: () => void done.push(`keepScroll ${selection.wanted()}`),
      rememberTabs: () => void done.push(`rememberTabs ${selection.wanted()}`),
      draw: () => void done.push(`draw ${selection.wanted()}`),
      moments: { chosen: { announce: () => void done.push('chosen') } },
    },
  );

  return { commands, selection, layout, done, entries, sent };
};

describe('the selection commands', () => {
  it("keep the work item left's places and tabs before the selection takes another, open it under its own head and draw it", async () => {
    const other = setup({ wide: true });

    await other.commands.select(2);
    // The places and tabs kept are the work item left's.
    expect(other.done.filter((one) => /^(keepScroll|rememberTabs)/.test(one))).toEqual(['keepScroll 1', 'rememberTabs 1']);
    expect([other.selection.wanted(), other.selection.placeholder(), other.sent]).toEqual([2, { workItemId: 2, error: null }, [{ workItemId: 2, sessionId: null }]]);
    expect(other.done.at(-1)).toBe('draw 2');
    // The row takes the focus, the pool ticket and the drawer give way, the composer leaves its draft and a refusal shown goes.
    expect(other.done).toEqual(expect.arrayContaining(['focusRow item:2', 'endPool', 'closeDrawer', 'leave', 'clear warning']));
    expect(other.layout.listChosen()).toBe(false);
    expect(other.entries).toEqual([{ how: 'replace', state: null, url: '#w=2' }]);
  });

  it('show the shown work item under its own head, on its Chat tab again where the tabs fold', async () => {
    const same = setup({ wanted: 3 });

    await same.commands.select(1);
    expect([same.selection.wanted(), same.selection.placeholder()]).toEqual([1, null]);
    expect(same.done).toContain('fold');

    const wide = setup({ wanted: 3, wide: true });

    await wide.commands.select(1);
    expect(wide.done).not.toContain('fold');
  });

  it("adds a phone's conversation as a history entry over the list's, and keeps a control's select behind the phone's list there", async () => {
    const phone = setup({ phone: true, list: true });

    await phone.commands.select(2);
    expect(phone.entries).toEqual([
      { how: 'replace', state: null, url: '#list' },
      { how: 'push', state: { switchboardConversation: true }, url: '#w=2' },
    ]);
    expect([phone.layout.listChosen(), phone.layout.listing()]).toEqual([false, false]);

    const behind = setup({ phone: true, list: true });

    await behind.commands.select(2, null, true);
    expect(behind.entries).toEqual([]);
    expect([behind.layout.listChosen(), behind.layout.listing(), behind.selection.wanted()]).toEqual([true, true, 2]);
    // In place: the drawer stays and the placeholder does not cover the list.
    expect(behind.done).not.toContain('closeDrawer');
    expect(behind.selection.placeholder()).toBeNull();

    // A phone's list shown before any work item was asked for gives way the same way.
    const first = setup({ phone: true, wanted: null });

    await first.commands.select(2);
    expect(first.entries.map((one) => one.how)).toEqual(['replace', 'push']);
  });

  it('send the comments still waiting first, and leave the choice to a later one made meanwhile', async () => {
    let sent = (): void => undefined;
    const flushing = new Promise<void>((resolve) => (sent = resolve));
    const waited = setup({ flushing });
    const first = waited.commands.select(2);

    // Nothing moves while the comments are on their way.
    await Promise.resolve();
    expect([waited.selection.wanted(), waited.entries]).toEqual([1, []]);

    const later = waited.commands.select(3);

    sent();
    await Promise.all([first, later]);
    expect(waited.selection.wanted()).toBe(3);
    expect(waited.entries).toEqual([{ how: 'replace', state: null, url: '#w=3' }]);
    expect(waited.done.filter((one) => one.startsWith('selected'))).toEqual(['selected 3']);
  });

  it('show a session of the shown work item under its head, keeping its tabs and places', async () => {
    const { commands, selection, done, sent } = setup();

    await commands.openSession(1, 's0');
    expect([selection.wanted(), selection.pending(), selection.placeholder(), sent]).toEqual([1, 1, null, [{ workItemId: 1, sessionId: 's0' }]]);
    expect(done).toEqual(expect.arrayContaining(['endPool', 'leave', 'clear warning']));
    expect(done.at(-1)).toBe('draw 1');
  });
});
