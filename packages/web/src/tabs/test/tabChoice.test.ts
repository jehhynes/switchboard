import { describe, expect, it } from 'vitest';
import { Store } from '../../shell/store.js';
import { tabChoice } from '../tabChoice.js';
import type { TabKind } from '../tabs.js';

/** A kind named `id` that shows while `shows` holds, with the opening rules `rules` gives it. */
const kind = (id: string, rules: Partial<TabKind> & { showing?: () => boolean } = {}): TabKind => ({
  id,
  tabs: () => [],
  shows: rules.showing ?? (() => true),
  pane: { Pane: () => null },
  open: () => false,
  route: () => ({ t: null }),
  ...rules,
});

/** Chat, History, Changes, Browser (a choice in both layouts) and Console, on a wide page unless `layout.wide` is false. */
const setup = (layout = { wide: true }, opens: { browser?: boolean; history?: boolean; console?: boolean } = {}) => {
  const chat = kind('conversation');
  const history = kind('history', { showing: () => opens.history !== false });
  const changes = kind('changes', { openAsFallback: () => undefined });
  const browser = kind('browser', { everyLayout: true, opens: () => opens.browser === true, opensFolded: () => opens.browser === true });
  const console = kind('console', { showing: () => opens.console !== false, saved: { reopen: (t) => t === 'console' }, fallback: () => history });
  const kinds = [chat, changes, history, browser, console];
  const choice = tabChoice({ home: chat, kinds, fallbacks: [history, changes] }, { wide: () => layout.wide }, new Store());

  return { choice, chat, history, changes, browser, console, layout };
};
const shown = (choice: ReturnType<typeof setup>['choice']) => [choice.main().id, choice.side().id];

describe('the choice of tabs', () => {
  it('shows the conversation beside a wide column, and a tab chosen in one layout leaves the other, but one of both layouts is chosen in both', () => {
    const { choice, chat, changes, browser, layout } = setup();

    expect(shown(choice)).toEqual(['conversation', 'history']);
    choice.choose(changes);
    expect(shown(choice)).toEqual(['conversation', 'changes']);
    expect(choice.chosen).toBe(true);
    choice.choose(chat);
    expect(shown(choice)).toEqual(['conversation', 'changes']);
    // Narrow, the conversation's pane shows Chat, the tab chosen here, and Changes chosen here is the column's choice too.
    layout.wide = false;
    expect(choice.homeShown()).toBe(true);
    choice.choose(changes);
    expect(shown(choice)).toEqual(['changes', 'changes']);
    choice.choose(chat);
    expect(shown(choice)).toEqual(['conversation', 'changes']);
    // Browser is one choice in both layouts; Chat chosen after it gives the column its fallback.
    choice.choose(browser);
    expect(shown(choice)).toEqual(['browser', 'browser']);
    choice.choose(chat);
    expect(shown(choice)).toEqual(['conversation', 'history']);
    layout.wide = true;
    choice.choose(browser);
    choice.choose(changes);
    expect(shown(choice)).toEqual(['conversation', 'changes']);
    expect(choice.kept()).toEqual({ side: 'changes', tab: 'conversation' });
  });

  it('tells its subscribers of each change of the choice, and of none when a command leaves it as it was', () => {
    const { choice, changes, history } = setup();
    let told = 0;

    choice.subscribe(() => void told++);
    choice.choose(changes);
    expect(told).toBe(1);
    choice.choose(changes);
    choice.replaceColumn(history, changes);
    expect(told).toBe(1);
    choice.chosen = false;
    expect(told).toBe(2);
  });

  it('opens a work item on the tab the server keeps, else the kind that opens, else the column fallback, and on Chat or the folded kind where narrow', () => {
    const narrow = setup({ wide: false }, { browser: true });

    narrow.choice.open('console');
    expect(shown(narrow.choice)).toEqual(['conversation', 'console']);
    narrow.choice.open(null);
    expect(shown(narrow.choice)).toEqual(['browser', 'browser']);

    const wide = setup({ wide: true }, { history: false });

    wide.choice.open(undefined);
    expect(shown(wide.choice)).toEqual(['conversation', 'changes']);
    wide.choice.open('console');
    expect(wide.choice.kept()).toEqual({ side: 'console', tab: 'console' });
  });

  it("shows a kind's fallback, else the conversation, in place of a kind with nothing to show, and gives way for good after a change", () => {
    const opens = { console: true, history: true };
    const { choice, console } = setup({ wide: false }, opens);

    choice.choose(console);
    opens.console = false;
    expect(choice.main().id).toBe('history');
    opens.history = false;
    expect(choice.main().id).toBe('conversation');
    // A change that leaves the choice nothing to show drops it, so Console coming back does not show again.
    opens.console = true;
    choice.giveWay(() => (opens.console = false));
    opens.console = true;
    expect(choice.kept().tab).toBe('conversation');
    // A kind that showed nothing before the change keeps its place.
    choice.choose(console);
    opens.console = false;
    choice.giveWay(() => undefined);
    expect(choice.kept().tab).toBe('console');
  });

  it('puts back a kept set, never the conversation in the column, and folds to Chat where narrow', () => {
    const { choice, layout } = setup();

    choice.restore({ side: 'conversation', tab: 'browser' });
    expect(choice.kept()).toEqual({ side: 'history', tab: 'browser' });
    expect(choice.chosen).toBe(true);
    choice.restore({ side: 'changes', tab: 'gone' });
    expect(choice.kept()).toEqual({ side: 'changes', tab: 'conversation' });
    layout.wide = false;
    choice.restore({ side: 'console', tab: 'console' });
    expect(choice.kept()).toEqual({ side: 'console', tab: 'conversation' });
    expect(choice.named('console')?.id).toBe('console');
    expect(choice.named('nothing')).toBeNull();
  });

  it("replaces the column's kind only where it shows it", () => {
    const { choice, history, console, changes } = setup();

    expect(choice.replaceColumn(console, changes)).toBe(false);
    expect(choice.replaceColumn(history, console)).toBe(true);
    expect(choice.side().id).toBe('console');
  });
});
