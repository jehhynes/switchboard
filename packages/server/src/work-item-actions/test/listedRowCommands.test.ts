import { expect, it, vi } from 'vitest';
import { POOL_ACTION, ROW_OPEN } from '@switchboard/core/rowRoutes';
import { readModel } from '../../read-model/readModel.js';
import type { Snapshot } from '../../read-model/snapshot.js';
import { declaredMethods } from '../../routes/test/declared.js';
import { LINK_KINDS } from '../../test/linkKinds.js';
import { item, NOW, pool, snapshot } from '../../test/viewFixtures.js';
import { WORK_ACTIONS } from '../../test/workActions.js';
import { listedRowCommands } from '../listedRowCommands.js';

function rowCommands(current: () => Snapshot, ports: Partial<Pick<Parameters<typeof listedRowCommands>[0], 'pageScopes' | 'send' | 'launch'>>) {
  const windows = 'C:/sb/windows';
  const unexpected = () => { throw new Error('Unexpected row command side effect'); };

  return declaredMethods(listedRowCommands({
    pageScopes: { isPage: (key) => key === 'page', scope: () => null },
    views: () => {
      const snapshot = current();

      return { snapshot, model: readModel(snapshot, NOW, windows, LINK_KINDS, WORK_ACTIONS) };
    },
    workActions: WORK_ACTIONS,
    send: unexpected,
    launch: { openCode: unexpected, openUrl: unexpected },
    windows,
    log: () => {},
    ...ports,
  }), { rowOpen: ROW_OPEN, poolAction: POOL_ACTION });
}

it('opens a listed row link and refuses it after the row leaves the list', () => {
  const url = 'https://example.test/issues/7';
  const workItem = item(7);
  let current = snapshot([{ ...workItem, ticket: { ...workItem.ticket, url } }]);
  const opened: string[] = [];
  const rows = rowCommands(() => current, {
    launch: {
      openCode: () => { throw new Error('Opening a link should not start VS Code'); },
      openUrl: (target) => { opened.push(target); },
    },
  });

  expect(rows.rowOpen('page', { opId: 'first', workItemId: 7, url })).toEqual({ status: 200, body: { opened: true } });
  current = snapshot([]);
  expect(rows.rowOpen('page', { opId: 'second', workItemId: 7, url })).toEqual({ status: 409, body: { error: 'This work item is no longer in the list.' } });
  expect(opened).toEqual([url]);
});

it("dispatches Start for a listed pool ticket whose triage chose a playbook", () => {
  const ticket = pool(17);
  const current = snapshot([], { pool: [ticket] });
  const send = vi.fn(() => null);
  const rows = rowCommands(() => current, { send });

  expect(rows.poolAction('page', { opId: 'start', ticketId: 17, id: 'start' })).toEqual({ status: 200, body: { done: true } });
  expect(send.mock.calls).toEqual([[{ type: 'pick', ticketId: 17 }]]);
});
