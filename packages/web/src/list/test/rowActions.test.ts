import { describe, expect, it } from 'vitest';
import type { PageRow } from '@switchboard/shared/routes/listHeaderRoutes';
import type { PageAction } from '@switchboard/shared/routes/workItemActionRoutes';
import { rowActions } from '../rowActions.js';
import type { RowActionPorts } from '../rowActions.js';
import { rowKey } from '../listState.js';
import { Store } from '../../shell/store.js';
import { listRow, mainText, pageForm, scope } from '../../test/pageFixtures.js';

const comment: PageAction = { id: 'comment', label: 'Add comment…', icon: 'comment', group: 'notes', form: pageForm('Add a comment', 'Add comment', { fields: [mainText()] }) };
const done: PageAction = { id: 'done', label: 'Mark done', icon: 'check', group: 'state', form: null };

/** The row controls over rows 1, the selected work item's, and 2; each call to the server waits until the test answers it. */
const setup = () => {
  const rows: PageRow[] = [listRow(1, { actions: [comment, done] }), listRow(2, { actions: [comment, done] })];
  const calls: Array<{ input: Record<string, unknown>; answer(value: unknown): void }> = [];
  const shown: string[] = [];
  const ports: RowActionPorts = {
    callRoute: (_route, input) => new Promise((resolve) => calls.push({ input, answer: (value) => resolve(value as never) })),
    newOp: () => 'op',
    now: () => 0,
  };
  const actions = rowActions(new Store(), ports, { row: () => rows[0]!, rowByKey: (key) => rows.find((row) => rowKey(row) === key) ?? null }, { scope: () => scope }, { show: (text) => void shown.push(text), clear: () => void shown.push('clear') });

  return { actions, calls, shown };
};

describe("a row's controls (rowActions.ts)", () => {
  it("opens the selected work item's form, keeps what is entered, refuses another row's, and closes it on Cancel", () => {
    const { actions, calls } = setup();
    const changes: string[] = [];

    actions.subscribe((next) => void changes.push(next.dialog === null ? 'closed' : next.dialog.values.join()));
    actions.choose('item:2', 'comment');
    expect(actions.dialog()).toBeNull();

    actions.choose('item:1', 'comment');
    actions.enter(0, 'Asked Ana');
    expect(actions.dialog()).toMatchObject({ row: 'item:1', action: { id: 'comment' }, values: ['Asked Ana'] });
    // A field the form does not have changes nothing.
    actions.enter(4, 'x');
    actions.cancel();
    actions.cancel();
    expect(actions.dialog()).toBeNull();
    expect(changes).toEqual(['', 'Asked Ana', 'closed']);
    expect(calls).toEqual([]);
  });

  it('runs a control without a form at once, makes the others wait while it runs, and shows why the server refused it', async () => {
    const { actions, calls, shown } = setup();

    actions.choose('item:1', 'done');
    expect(actions.acting()).toBe(true);
    expect(calls.map((call) => call.input)).toEqual([{ scopeGen: 3, opId: 'op', workItemId: 1, id: 'done' }]);
    actions.choose('item:1', 'comment');
    expect(actions.dialog()).toBeNull();

    calls[0]!.answer({ failed: { status: 409, body: { error: 'It is done already.' } } });
    await Promise.resolve();
    await Promise.resolve();
    expect(actions.acting()).toBe(false);
    expect(shown).toEqual(['It is done already.']);
  });

  it("sends the form's entries with its control and closes it once the server answers", async () => {
    const { actions, calls, shown } = setup();

    actions.choose('item:1', 'comment');
    actions.go({ text: 'Asked Ana' });
    expect(calls.map((call) => call.input)).toEqual([{ scopeGen: 3, opId: 'op', workItemId: 1, id: 'comment', text: 'Asked Ana' }]);
    // A second go while the first runs sends nothing.
    actions.go({ text: 'again' });
    expect(calls).toHaveLength(1);

    calls[0]!.answer({ value: {} });
    await Promise.resolve();
    await Promise.resolve();
    expect([actions.dialog(), actions.acting(), shown]).toEqual([null, false, ['clear']]);
  });
});
