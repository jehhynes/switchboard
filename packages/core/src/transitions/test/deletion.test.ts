import { describe, expect, it } from 'vitest';
import { deleteWorkItem } from '../deletion.js';
import type { DeleteRecords } from '../deletion.js';
import type { StopTarget } from '../../providers/provider.js';

// The transition runs on records built here: no store, no providers, no harness.

const DELETE = { type: 'delete', workItemId: 4 } as const;
const TICKET = { id: 2, snoozed: false, pool: false, otherWorkItems: false };

/** A stop target as a provider gives one; its fields beyond the session's ID are the provider's own. */
function target(sessionId: string, own: Partial<StopTarget> = {}): StopTarget {
  return { sessionId, provider: 'acme', shortId: null, ...own };
}

function records(change: Partial<DeleteRecords> = {}): DeleteRecords {
  return { item: { id: 4, ticketId: 2 }, sessions: [], childTickets: [], ticket: TICKET, ...change };
}

describe('delete (PRD R120)', () => {
  it('stops each session its provider gives a stop target for, a starting one included, with the target as given', () => {
    const starting = target('s3', { data: { runs: 'in the acme daemon' } });
    const outcome = deleteWorkItem(
      records({
        sessions: [
          { session: { id: 's1', state: 'ended' }, stop: null },
          { session: { id: 's2', state: 'idle' }, stop: target('s2', { shortId: 'abc' }) },
          { session: { id: 's3', state: 'starting' }, stop: starting },
        ],
      }),
      DELETE,
    );

    expect(outcome).toEqual({ changes: { stops: [target('s2', { shortId: 'abc' }), starting], taskOrigins: [], workItemId: 4, unsnooze: null }, fact: { type: 'deleted' } });
  });

  it("deletes with no stop for a session its provider gives none, as one in the operator's own window (PRD R81)", () => {
    expect(deleteWorkItem(records({ sessions: [{ session: { id: 's1', state: 'running' }, stop: null }] }), DELETE)).toMatchObject({ changes: { stops: [] } });
  });

  it('refuses while a session starts that its provider cannot stop yet, and refuses an unknown work item', () => {
    expect(deleteWorkItem(records({ sessions: [{ session: { id: 's1', state: 'starting' }, stop: null }] }), DELETE)).toEqual({ refused: 'The session is starting. Delete the work item once it has started.' });
    expect(deleteWorkItem({ item: null, sessions: [], childTickets: [], ticket: null }, DELETE)).toEqual({ refused: 'Unknown work item 4.' });
  });

  it("keeps naming each follow-up's origin a task once its parent is gone (PRD R27)", () => {
    expect(deleteWorkItem(records({ childTickets: [5, 6] }), DELETE)).toMatchObject({ changes: { taskOrigins: [5, 6] } });
  });

  it('ends the snooze of a ticket left with no work item outside the pool, and keeps it otherwise (PRD R56)', () => {
    const unsnooze = (ticket: Partial<typeof TICKET>) => {
      const outcome = deleteWorkItem(records({ ticket: { ...TICKET, snoozed: true, ...ticket } }), DELETE);

      return 'changes' in outcome ? outcome.changes.unsnooze : outcome;
    };

    expect(unsnooze({})).toBe(2);
    expect(unsnooze({ otherWorkItems: true })).toBeNull();
    expect(unsnooze({ pool: true })).toBeNull();
    expect(unsnooze({ snoozed: false })).toBeNull();
  });
});
