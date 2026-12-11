import { describe, expect, it } from 'vitest';
import { Harness, issue } from '../../flow/test/flowHarness.js';
import { buildSnapshot } from '../../read-model/snapshot.js';
import { listedRow, readModel } from '../../read-model/readModel.js';
import { inputs } from '../../read-model/test/snapshotFixtures.js';
import { BUILT_IN_PROVIDERS } from '../../test/providers.js';
import { LINK_KINDS } from '../../test/linkKinds.js';
import { WORK_ACTIONS } from '../../test/workActions.js';
import { historyView } from '../../read-model/history.js';
import { HISTORY_PROVIDERS } from '../../test/viewFixtures.js';
import { BUILT_IN_KEY_LABELS } from '../../test/sourcePlugins.js';

/** The work item's row as the page lists it now. */
function rowOf(h: Harness, id: number) {
  const snapshot = buildSnapshot(h.store, { ...inputs(), settings: h.settings, playbooks: [...h.playbooks], now: h.now }, BUILT_IN_PROVIDERS);

  return listedRow(readModel(snapshot, h.now, 'C:/w', LINK_KINDS, WORK_ACTIONS), { workItemId: id })!;
}

describe('Rename', () => {
  it("shows the name in place of the ticket's title, with the ticket's title beside it, and keeps it while a poll changes the ticket's title", () => {
    const h = new Harness();
    h.poll(issue('1'));

    expect(h.send({ type: 'rename', workItemId: 1, name: '  Inbox badge  ' }).refused).toBeNull();
    expect(h.item(1).name).toBe('Inbox badge');
    expect(rowOf(h, 1)).toMatchObject({ title: 'Inbox badge', sourceTitle: 'Issue 1' });

    h.poll({ ...issue('1'), title: 'Badge counts archived threads' });

    expect(h.store.work.ticket(1)?.title).toBe('Badge counts archived threads');
    expect(rowOf(h, 1)).toMatchObject({ title: 'Inbox badge', sourceTitle: 'Badge counts archived threads' });
    expect(rowOf(h, 1).search).toMatch(/^Inbox badge · Badge counts archived threads · /);
  });

  it("clears the name with null, a blank name or the ticket's own title, so the ticket's title shows and follows the source again", () => {
    const h = new Harness();
    h.poll(issue('1'));

    for (const name of [null, '   ', 'Issue 1']) {
      h.act({ type: 'rename', workItemId: 1, name: 'Mine' });
      expect(h.send({ type: 'rename', workItemId: 1, name }).refused).toBeNull();
      expect(h.item(1).name).toBeNull();
    }

    h.poll({ ...issue('1'), title: 'Renamed at the source' });

    const row = rowOf(h, 1);

    expect([row.title, 'sourceTitle' in row]).toEqual(['Renamed at the source', false]);
  });

  it('refuses a name over 120 characters, one of several lines, or an unknown work item, and changes nothing', () => {
    const h = new Harness();
    h.poll(issue('1'));
    h.act({ type: 'rename', workItemId: 1, name: 'Mine' });

    expect(h.send({ type: 'rename', workItemId: 1, name: 'x'.repeat(121) }).refused).toBe('Keep the name to 120 characters.');
    expect(h.send({ type: 'rename', workItemId: 1, name: 'One\nTwo' }).refused).toBe('Write the name on one line.');
    expect(h.send({ type: 'rename', workItemId: 9, name: 'Mine' }).refused).toBe('Unknown work item 9.');
    expect(h.item(1).name).toBe('Mine');
    expect(h.send({ type: 'rename', workItemId: 1, name: 'x'.repeat(120) }).refused).toBeNull();
  });

  it("keeps a standalone session's name over its provider's titles, and shows the provider's title again once cleared", () => {
    const h = new Harness();
    h.act({ type: 'new-session', repoRoot: 'D:/git/widgets-app', provider: 'codex', prompt: 'Find the badge bug' });
    h.act({ type: 'rename', workItemId: 1, name: 'Badge' });
    h.act({ type: 'conversation-title', workItemId: 1, text: 'Inbox badge fix', origin: 'provider-manual' });

    expect(rowOf(h, 1)).toMatchObject({ title: 'Badge', sourceTitle: 'Inbox badge fix' });

    h.act({ type: 'rename', workItemId: 1, name: null });

    expect(rowOf(h, 1).title).toBe('Inbox badge fix');
  });

  it('records each rename in History as yours, with the name, and the cleared name', () => {
    const h = new Harness();
    h.poll(issue('1'));
    h.act({ type: 'rename', workItemId: 1, name: 'Inbox badge' });
    h.act({ type: 'rename', workItemId: 1, name: null });

    expect(h.store.ticketHistory(1)!.events.filter((event) => event.type === 'rename')).toMatchObject([
      { actor: 'operator', workItemId: 1, fact: { type: 'renamed', name: 'Inbox badge' } },
      { actor: 'operator', workItemId: 1, fact: { type: 'renamed', name: null } },
    ]);

    // The name's own change is not listed again under the line that says it, and History's head shows the name while it is set.
    const view = historyView(h.store.ticketHistory(1)!, h.now, HISTORY_PROVIDERS, BUILT_IN_KEY_LABELS);
    const renames = view.sections.flatMap((section) => section.entries).filter((entry) => entry.icon === 'edit');

    expect(renames.map((entry) => [entry.text, entry.detail, entry.lines])).toEqual([
      ['You renamed it', 'Inbox badge', []],
      ['You cleared its name', null, []],
    ]);
    expect(view.title).toBe('Issue 1');

    h.act({ type: 'rename', workItemId: 1, name: 'Inbox badge' });
    expect(historyView(h.store.ticketHistory(1)!, h.now, HISTORY_PROVIDERS, BUILT_IN_KEY_LABELS).title).toBe('Inbox badge');
  });
});
