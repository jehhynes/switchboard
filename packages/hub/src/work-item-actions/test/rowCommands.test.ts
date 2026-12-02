import { afterEach, describe, expect, it } from 'vitest';
import { Store } from '@switchboard/core';
import { POOL_ACTION, ROW_ACTION, ROW_COMMAND, ROW_MOVE, ROW_OPEN, ROW_PASTE } from '@switchboard/core/rowRoutes';
import type { ControlName } from '@switchboard/core/rowRoutes';
import { PageScopes } from '../../access/pageScopes.js';
import { declaredMethods } from '../../routes/test/declared.js';
import { WINDOWS, stored, world } from '../../conversation/test/conversationFixtures.js';
import { RowCommands } from '../rowCommands.js';

describe("the web page's row commands in the window scope rule (architecture.md § Web page)", () => {
  const stores: Store[] = [];

  afterEach(() => {
    for (const store of stores.splice(0)) store.close();
  });

  function setup() {
    const store = Store.open(':memory:');
    const view = world();
    let keys = 0;
    const scopes = new PageScopes({ store: { workItem: (id) => store.work.workItem(id), ticket: (id) => store.work.ticket(id), sessionsFor: (workItemId) => store.sessions.sessionsFor(workItemId) }, windows: WINDOWS, newKey: () => `k${++keys}` });
    const rows = declaredMethods(new RowCommands({
      pageScopes: scopes,
      rowAction: (workItemId, name, snooze) => {
        actions.push([workItemId, name, snooze]);
        return 'id' in name && name.id === 'approve' ? { error: 'This work item can no longer do that.', code: 'not-offered' } : null;
      },
      rowPaste: async (_workItemId, label) => {
        await Promise.resolve();
        duringPaste();
        if (label === 'Broken') {
          throw new Error('gone');
        }
        return label === 'Reply' ? 'Dear Ana' : null;
      },
      rowCommand: async (workItemId, label) => {
        commands.push([workItemId, label]);
        return label === 'Open report' ? null : 'This work item can no longer do that.';
      },
      rowMove: (workItemId, after) => {
        moves.push([workItemId, after]);
        return workItemId === 8 ? 'The work item is not in Ready for review.' : null;
      },
      poolAction: (ticketId, name, extra) => {
        pools.push([ticketId, name, extra]);
        return 'id' in name && name.id === 'start' ? null : 'The ticket no longer offers this.';
      },
      rowOpen: (rowKey, url) => {
        opens.push([rowKey, url]);
        return url === 'https://gone.test/' ? 'The work item no longer links to this.' : null;
      },
    }), { rowAction: ROW_ACTION, poolAction: POOL_ACTION, rowMove: ROW_MOVE, rowCommand: ROW_COMMAND, rowOpen: ROW_OPEN, rowPaste: ROW_PASTE });
    const actions: Array<[number, ControlName, { until: number | null; comment: string | null; text?: string | null; choice?: string | null }]> = [];
    const opens: Array<[string, string]> = [];
    const pools: Array<[number, ControlName, unknown]> = [];
    const moves: Array<[number, number | null]> = [];
    const commands: Array<[number, string]> = [];
    let duringPaste = () => {};
    const whilePasting = (run: () => void) => void (duringPaste = run);

    stores.push(store);
    stored(store, view);
    scopes.update(view.view);

    const openPage = () => ({ key: scopes.openPage() });

    return { store, view, scopes, rows, openPage, actions, opens, commands, pools, moves, whilePasting };
  }

  it("runs a row action only on the page's selected work item, for a page key and its scope generation, once per opId", async () => {
    const { scopes, rows, openPage, view, actions } = setup();
    const page = openPage();
    const window = 'forged';

    expect(rows.rowAction(page.key, { scopeGen: 0, opId: 'a', workItemId: 3, id: 'start' }).status).toBe(403);
    scopes.select(page.key, 3);

    expect(rows.rowAction(page.key, { scopeGen: 1, opId: 'a', workItemId: 2, id: 'start' }).status).toBe(403);
    expect(rows.rowAction(window, { scopeGen: 1, opId: 'a', workItemId: 2, id: 'start' }).status).toBe(403);
    expect(rows.rowAction(page.key, { scopeGen: 0, opId: 'a', workItemId: 3, id: 'start' })).toEqual({ status: 409, body: { error: "The window's conversation changed.", code: 'scope-changed' } });
    expect(actions).toEqual([]);

    expect(rows.rowAction(page.key, { scopeGen: 1, opId: 'a', workItemId: 3, id: 'snooze', until: 5, comment: '  later ' })).toEqual({ status: 200, body: { done: true } });
    expect(rows.rowAction(page.key, { scopeGen: 1, opId: 'a', workItemId: 3, id: 'snooze', until: 5 })).toEqual({ status: 200, body: { done: true } });
    expect(rows.rowAction(page.key, { scopeGen: 1, opId: 'b', workItemId: 3, id: 'approve' })).toEqual({ status: 409, body: { error: 'This work item can no longer do that.', code: 'not-offered' } });
    expect(rows.rowAction(page.key, { scopeGen: 1, opId: 'c', workItemId: 3, id: 'comment', text: 'Asked Ana', choice: null }).status).toBe(200);
    // A page from before IDs names the control by its label, which reaches the hub's check as a label.
    expect(rows.rowAction(page.key, { scopeGen: 1, opId: 'd', workItemId: 3, label: 'Mark done' }).status).toBe(200);
    expect(actions).toEqual([
      [3, { id: 'snooze' }, { until: 5, comment: 'later', text: null, choice: null }],
      [3, { id: 'approve' }, { until: null, comment: null, text: null, choice: null }],
      [3, { id: 'comment' }, { until: null, comment: null, text: 'Asked Ana', choice: null }],
      [3, { label: 'Mark done' }, { until: null, comment: null, text: null, choice: null }],
    ]);

    expect(await rows.rowPaste(page.key, { scopeGen: 1, workItemId: 3, label: 'Reply' })).toEqual({ status: 200, body: { text: 'Dear Ana' } });
    expect((await rows.rowPaste(page.key, { scopeGen: 1, workItemId: 3, label: 'Other' })).status).toBe(409);
    expect((await rows.rowPaste(page.key, { scopeGen: 1, workItemId: 2, label: 'Reply' })).status).toBe(403);
  });

  it("refuses Copy's drafted text when the page's selection moves or the page closes while the draft is read", async () => {
    const { scopes, rows, openPage, whilePasting } = setup();
    const page = openPage();

    scopes.select(page.key, 3);
    whilePasting(() => scopes.select(page.key, 2));
    expect(await rows.rowPaste(page.key, { scopeGen: 1, workItemId: 3, label: 'Reply' })).toEqual({ status: 409, body: { error: "The window's conversation changed.", code: 'scope-changed' } });

    scopes.select(page.key, 3);
    whilePasting(() => {});
    expect(await rows.rowPaste(page.key, { scopeGen: 3, workItemId: 3, label: 'Broken' })).toEqual({ status: 409, body: { error: 'Broken could not be read: gone' } });
    // A read that fails after the page moved answers that the page moved.
    whilePasting(() => scopes.select(page.key, 2));
    expect(await rows.rowPaste(page.key, { scopeGen: 3, workItemId: 3, label: 'Broken' })).toEqual({ status: 409, body: { error: "The window's conversation changed.", code: 'scope-changed' } });

    scopes.select(page.key, 3);
    whilePasting(() => scopes.close(page.key));
    expect((await rows.rowPaste(page.key, { scopeGen: 5, workItemId: 3, label: 'Reply' })).status).toBe(403);
  });

  it("runs Open in VS Code only on the page's selected work item, for its scope generation, once per opId", async () => {
    const { scopes, rows, openPage, view, commands } = setup();
    const page = openPage();
    const window = 'forged';

    expect((await rows.rowCommand(page.key, { scopeGen: 0, opId: 'a', workItemId: 3, label: 'Open report' })).status).toBe(403);
    scopes.select(page.key, 3);
    expect((await rows.rowCommand(page.key, { scopeGen: 1, opId: 'a', workItemId: 2, label: 'Open report' })).status).toBe(403);
    expect((await rows.rowCommand(window, { scopeGen: 1, opId: 'a', workItemId: 2, label: 'Open report' })).status).toBe(403);
    expect((await rows.rowCommand(page.key, { scopeGen: 0, opId: 'a', workItemId: 3, label: 'Open report' })).status).toBe(409);
    expect(commands).toEqual([]);
    expect(await rows.rowCommand(page.key, { scopeGen: 1, opId: 'a', workItemId: 3, label: 'Open report' })).toEqual({ status: 200, body: { done: true } });
    expect(await rows.rowCommand(page.key, { scopeGen: 1, opId: 'a', workItemId: 3, label: 'Open report' })).toEqual({ status: 200, body: { done: true } });
    expect(await rows.rowCommand(page.key, { scopeGen: 1, opId: 'b', workItemId: 3, label: 'History' })).toEqual({ status: 409, body: { error: 'This work item can no longer do that.' } });
    expect(commands).toEqual([[3, 'Open report'], [3, 'History']]);
  });

  it("opens a listed row's link for a page key on any work item, not only the selected one, once per opId, and says why not", () => {
    const { scopes, rows, openPage, view, opens } = setup();
    const page = openPage();
    const window = 'forged';

    expect(rows.rowOpen(window, { opId: 'a', workItemId: 2, url: 'https://x.test/' }).status).toBe(403);
    expect(opens).toEqual([]);
    // No select first: a pill opens on an unselected row.
    expect(rows.rowOpen(page.key, { opId: 'a', workItemId: 2, url: 'https://x.test/' })).toEqual({ status: 200, body: { opened: true } });
    expect(rows.rowOpen(page.key, { opId: 'a', workItemId: 2, url: 'https://x.test/' })).toEqual({ status: 200, body: { opened: true } });
    expect(rows.rowOpen(page.key, { opId: 'b', workItemId: 3, url: 'https://gone.test/' })).toEqual({ status: 409, body: { error: 'The work item no longer links to this.' } });
    // A pool ticket's row, by its ticket.
    expect(rows.rowOpen(page.key, { opId: 'c', ticketId: 9, url: 'https://x.test/9' }).status).toBe(200);
    expect(opens).toEqual([['item:2', 'https://x.test/'], ['item:3', 'https://gone.test/'], ['ticket:9', 'https://x.test/9']]);
  });

  it("runs a pool ticket's control for a page key without a selection, once per opId, and says why not", () => {
    const { scopes, rows, openPage, view, pools } = setup();
    const page = openPage();
    const window = 'forged';

    expect(rows.poolAction(window, { opId: 'a', ticketId: 9, id: 'start' }).status).toBe(403);
    expect(pools).toEqual([]);
    expect(rows.poolAction(page.key, { opId: 'a', ticketId: 9, id: 'start' })).toEqual({ status: 200, body: { done: true } });
    expect(rows.poolAction(page.key, { opId: 'a', ticketId: 9, id: 'start' })).toEqual({ status: 200, body: { done: true } });
    expect(rows.poolAction(page.key, { opId: 'b', ticketId: 9, id: 'start-with-guidance', text: 'Use staging', choice: 'dev:fix' })).toEqual({ status: 409, body: { error: 'The ticket no longer offers this.' } });
    expect(pools).toEqual([
      [9, { id: 'start' }, { until: null, comment: null, text: null, choice: null }],
      [9, { id: 'start-with-guidance' }, { until: null, comment: null, text: 'Use staging', choice: 'dev:fix' }],
    ]);
  });

  it("moves a dragged Ready for review row for a page key without a selection, once per opId, and says why not (PRD R73)", () => {
    const { scopes, rows, openPage, view, moves } = setup();
    const page = openPage();
    const window = 'forged';

    expect(rows.rowMove(window, { opId: 'a', workItemId: 3, after: null }).status).toBe(403);
    expect(moves).toEqual([]);
    expect(rows.rowMove(page.key, { opId: 'a', workItemId: 3, after: 4 })).toEqual({ status: 200, body: { done: true } });
    expect(rows.rowMove(page.key, { opId: 'a', workItemId: 3, after: 4 })).toEqual({ status: 200, body: { done: true } });
    expect(rows.rowMove(page.key, { opId: 'b', workItemId: 3, after: null })).toEqual({ status: 200, body: { done: true } });
    expect(rows.rowMove(page.key, { opId: 'c', workItemId: 8, after: 3 })).toEqual({ status: 409, body: { error: 'The work item is not in Ready for review.' } });
    expect(moves).toEqual([[3, 4], [3, null], [8, 3]]);
  });
});
