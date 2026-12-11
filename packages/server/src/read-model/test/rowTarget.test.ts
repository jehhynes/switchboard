import { describe, expect, it } from 'vitest';
import { listsWorkItem } from '../rowTarget.js';
import type { PoolView, WorkItemView } from '../snapshot.js';
import { item, NOW, snapshot, triage } from '../../test/viewFixtures.js';

describe('listsWorkItem', () => {
  const worktree = { id: 1, ticketId: 1, path: 'D:/git/widgets-wt/101-fix', branch: '101-fix', linkedBy: 'report' as const };
  const zoho = (id: number, patch: Partial<WorkItemView['ticket']> = {}): WorkItemView['ticket'] => ({ ...item(id).ticket, source: 'zoho', sourceKey: `Z${id}`, title: `Case ${id}`, url: '', ...patch });
  const pooled = (id: number, patch: Partial<PoolView> = {}): PoolView => ({ ticket: zoho(id, { pool: true, assigned: false }), triage: triage({ ticketId: id, workItemId: null, playbook: 'support:defect' }), focus: null, links: [], returned: 0, playbookChoices: [], repository: null, ...patch });
  // A snoozed ticket 8 with a done and an open work item, a snoozed pool ticket 9 with a done work item, and one row per other group.
  const data = snapshot(
    [
      item(1, { status: 'awaiting-approval', worktree }),
      item(2),
      item(3, { status: 'triaging', playbook: null }),
      item(4, { status: 'done', doneAt: NOW, ticket: { ...item(4).ticket, source: 'adhoc', sourceKey: '7', url: '' }, playbook: null }),
      item(5, { ticketId: 8, status: 'done', doneAt: NOW, ticket: zoho(8, { snoozed: true }) }),
      item(6, { ticketId: 8, status: 'unstarted', ticket: zoho(8, { snoozed: true }) }),
      item(7, { ticketId: 9, status: 'done', doneAt: NOW, ticket: zoho(9, { snoozed: true }) }),
    ],
    { pool: [pooled(10), pooled(9, { ticket: zoho(9, { pool: true, assigned: false, snoozed: true }), triage: null })] },
  );

  it('finds a row that shows a work item, the snoozed row representing a hidden one, and none for a work item the list lacks', () => {
    expect(listsWorkItem(data, 4)).toBe(true);
    // Ticket 8's done work item is hidden behind its open one's Snoozed row, and ticket 9's behind its pool row.
    expect(listsWorkItem(data, 5)).toBe(true);
    expect(listsWorkItem(data, 7)).toBe(true);
    expect(listsWorkItem(data, 99)).toBe(false);
  });
});
