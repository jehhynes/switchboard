import { describe, expect, it } from 'vitest';
import type { Playbook } from '../../settings/playbook.js';
import { CARRIED_SESSION_STATUS, editedPrompt, HOLDS_APPROVAL, IN_TURN_AGAIN, ITEM_SESSION_STATUS, itemSession, markedDone, reopen, retry, RUNS_AGAIN, SETUP_ONLY, start } from '../workItemCommands.js';
import type { ReopenRecords } from '../workItemCommands.js';

// The transitions run on records built here: no store, no providers, no harness.

const PLAYBOOKS = new Map<string, Pick<Playbook, 'kind' | 'name'>>([
  ['dev:develop', { kind: 'task', name: 'dev:develop' }],
  ['dev:review', { kind: 'task', name: 'dev:review' }],
  ['dev:triage', { kind: 'triage', name: 'dev:triage' }],
]);

describe('Start', () => {
  const unstarted = { id: 4, status: 'unstarted' as const, playbook: 'dev:develop', taskPrompt: null };
  const START = { type: 'start', workItemId: 4 } as const;

  it('writes the trimmed guidance and the chosen playbook, else keeps triage’s', () => {
    expect(start({ item: unstarted, ticket: { source: 'github' }, playbooks: PLAYBOOKS }, { ...START, guidance: '  Keep it small. ', playbook: 'dev:review' })).toEqual({
      changes: { workItem: { id: 4, patch: { guidance: 'Keep it small.', playbook: 'dev:review' } } },
    });
    expect(start({ item: unstarted, ticket: { source: 'github' }, playbooks: PLAYBOOKS }, { ...START, guidance: '   ' })).toEqual({ changes: { workItem: { id: 4, patch: { guidance: null, playbook: 'dev:develop' } } } });
  });

  it('writes an edited prompt of a work item without a playbook, and refuses one for a work item that runs its playbook’s', () => {
    const adhoc = { ...unstarted, playbook: null, taskPrompt: 'Fix the build' };

    expect(start({ item: adhoc, ticket: { source: 'adhoc' }, playbooks: PLAYBOOKS }, { ...START, prompt: 'Fix the build and the docs' })).toMatchObject({ changes: { workItem: { patch: { taskPrompt: 'Fix the build and the docs' } } } });
    // The stored prompt sent again is no edit.
    expect(start({ item: adhoc, ticket: { source: 'adhoc' }, playbooks: PLAYBOOKS }, { ...START, prompt: ' Fix the build ' })).not.toHaveProperty('changes.workItem.patch.taskPrompt');
    expect(editedPrompt(adhoc, ' Fix the build ')).toBeNull();
    expect(start({ item: unstarted, ticket: { source: 'github' }, playbooks: PLAYBOOKS }, { ...START, prompt: 'Something else' })).toEqual({ refused: "The work item runs its playbook's prompt." });
  });

  it('refuses a playbook it cannot choose, a work item that is not unstarted, a done one and an unknown one', () => {
    expect(start({ item: unstarted, ticket: { source: 'github' }, playbooks: PLAYBOOKS }, { ...START, playbook: 'dev:triage' })).toHaveProperty('refused');
    expect(start({ item: { ...unstarted, status: 'queued' }, ticket: { source: 'github' }, playbooks: PLAYBOOKS }, START)).toEqual({ refused: 'The work item is not waiting for Start.' });
    expect(start({ item: { ...unstarted, status: 'done' }, ticket: { source: 'github' }, playbooks: PLAYBOOKS }, START)).toEqual({ refused: 'The work item is done.' });
    expect(start({ item: null, ticket: null, playbooks: PLAYBOOKS }, START)).toEqual({ refused: 'Unknown work item 4.' });
  });
});

describe('Retry and Mark done', () => {
  const RETRY = { type: 'retry', workItemId: 4 } as const;
  const failed = { id: 4, status: 'failed' as const, interactive: false };
  const ended = { kind: 'setup' as const, state: 'ended' as const };
  const none = { latest: null, worktree: false, triage: null };

  it('queues a failed work item, triages one that failed at triage, and starts a standalone session again at once', () => {
    expect(retry({ item: failed, ...none }, RETRY)).toEqual({ changes: { next: 'queue' } });
    expect(retry({ item: failed, ...none, triage: { error: 'The classifier timed out.' } }, RETRY)).toEqual({ changes: { next: 'triage' } });
    expect(retry({ item: { ...failed, interactive: true }, ...none, triage: { error: 'x' } }, RETRY)).toEqual({ changes: { next: 'start' } });
  });

  it('queues a blocked setup whatever stopped it, and refuses another blocked work item', () => {
    const blocked = { ...failed, status: 'blocked' as const };

    for (const worktree of [false, true]) {
      expect(retry({ item: blocked, ...none, latest: ended, worktree }, RETRY)).toEqual({ changes: { next: 'queue' } });
    }

    expect(retry({ item: blocked, ...none, latest: { ...ended, kind: 'task' } }, RETRY)).toEqual({ refused: 'The work item has not failed.' });
    expect(retry({ item: blocked, ...none }, RETRY)).toEqual({ refused: 'The work item has not failed.' });
  });

  it('starts setup in the chosen provider only for a setup with no worktree linked', () => {
    const blocked = { ...failed, status: 'blocked' as const };

    expect(retry({ item: blocked, ...none, latest: ended }, { ...RETRY, provider: 'codex' })).toEqual({ changes: { next: 'setup', provider: 'codex' } });
    expect(retry({ item: failed, ...none, latest: ended }, { ...RETRY, provider: 'codex' })).toEqual({ changes: { next: 'setup', provider: 'codex' } });
    expect(retry({ item: blocked, ...none, latest: ended, worktree: true }, { ...RETRY, provider: 'codex' })).toEqual({ refused: SETUP_ONLY });
    expect(retry({ item: failed, ...none, latest: { ...ended, kind: 'task' } }, { ...RETRY, provider: 'codex' })).toEqual({ refused: SETUP_ONLY });
    expect(retry({ item: failed, ...none, latest: ended, triage: { error: 'x' } }, { ...RETRY, provider: 'codex' })).toEqual({ refused: SETUP_ONLY });
  });

  it('refuses a work item that has not failed, has an active session, is done or is unknown', () => {
    expect(retry({ item: { ...failed, status: 'running' }, ...none }, RETRY)).toEqual({ refused: 'The work item has not failed.' });
    expect(retry({ item: failed, ...none, latest: { ...ended, state: 'idle' } }, RETRY)).toEqual({ refused: 'The work item has an active session.' });
    expect(retry({ item: { ...failed, status: 'done' }, ...none }, RETRY)).toEqual({ refused: 'The work item is done.' });
    expect(retry({ item: null, ...none }, RETRY)).toEqual({ refused: 'Unknown work item 4.' });
  });

  it('marks only an open work item done', () => {
    const MARK = { type: 'mark-done', workItemId: 4 } as const;

    expect(markedDone({ id: 4, status: 'blocked' }, MARK)).toEqual({ changes: { done: 4 } });
    expect(markedDone({ id: 4, status: 'done' }, MARK)).toEqual({ refused: 'The work item is done.' });
    expect(markedDone(null, MARK)).toEqual({ refused: 'Unknown work item 4.' });
  });
});

describe('Reopen', () => {
  const REOPEN = { type: 'reopen', workItemId: 4 } as const;
  const OPENED = { doneAt: null, doneReason: null, arrivedAt: null, warning: null, error: null, unassignedAt: null, queuedAt: null };

  function records(change: Partial<ReopenRecords> = {}): ReopenRecords {
    return {
      item: { id: 4, status: 'done', interactive: false, playbook: 'dev:develop', taskPrompt: null },
      ticketItems: [{ id: 4, status: 'done' }],
      ticket: { claimKey: null },
      latest: { id: 's1', kind: 'task', state: 'idle', outcome: 'stopped' },
      approval: null,
      ...change,
    };
  }

  it('opens where the work stands: finished after its turn, running in a turn, waiting for a kept approval, holding it in a turn', () => {
    expect(reopen(records(), REOPEN)).toEqual({ changes: { session: { id: 's1', patch: { outcome: null, outcomeDetail: null } }, status: { status: 'finished', ...OPENED } } });
    expect(reopen(records({ latest: { id: 's1', kind: 'task', state: 'running', outcome: null } }), REOPEN)).toEqual({ changes: { session: null, status: { status: 'running', ...OPENED } } });
    expect(reopen(records({ approval: { state: 'kept' } }), REOPEN)).toMatchObject({ changes: { status: { status: 'awaiting-approval' } } });
    expect(reopen(records({ approval: { state: 'kept' }, latest: { id: 's1', kind: 'task', state: 'running', outcome: null } }), REOPEN)).toMatchObject({ changes: { status: { status: 'running' }, approval: 'pending' } });
    // An approval not kept, as after a done report, does not wait again.
    expect(reopen(records({ approval: { state: 'none' } }), REOPEN)).toMatchObject({ changes: { status: { status: 'finished' } } });
  });

  it('waits for Start or triage without a task session, keeps an opened outcome, and runs a standalone session', () => {
    expect(reopen(records({ latest: { id: 's1', kind: 'setup', state: 'ended', outcome: 'done' } }), REOPEN)).toMatchObject({ changes: { status: { status: 'unstarted' } } });
    expect(reopen(records({ item: { id: 4, status: 'done', interactive: false, playbook: null, taskPrompt: null }, latest: null }), REOPEN)).toEqual({ changes: { session: null, status: { status: 'triaging', ...OPENED } } });
    expect(reopen(records({ latest: { id: 's1', kind: 'task', state: 'idle', outcome: 'opened' } }), REOPEN)).toMatchObject({ changes: { session: null } });
    expect(reopen(records({ item: { id: 4, status: 'done', interactive: true, playbook: null, taskPrompt: 'hi' } }), REOPEN)).toMatchObject({ changes: { status: { status: 'running' } } });
  });

  it('refuses an open work item, an earlier one of its ticket, a claimed ticket and an unknown work item', () => {
    expect(reopen(records({ item: { id: 4, status: 'blocked', interactive: false, playbook: 'dev:develop', taskPrompt: null } }), REOPEN)).toEqual({ refused: 'The work item is not done.' });
    expect(reopen(records({ ticketItems: [{ id: 4, status: 'done' }, { id: 7, status: 'done' }] }), REOPEN)).toEqual({ refused: 'Only the latest work item of a ticket with no open work item can be reopened.' });
    expect(reopen(records({ ticket: { claimKey: 'assignment-1' } }), REOPEN)).toEqual({ refused: "Another session claims the ticket's assignment." });
    expect(reopen(records({ item: null, ticket: null }), REOPEN)).toEqual({ refused: 'Unknown work item 4.' });
  });
});

describe('New session in this work item…', () => {
  const ASK = { type: 'item-session', workItemId: 4, prompt: '  Look at the logs. ' } as const;
  const item = { id: 4, status: 'finished' as const };
  const records = (over: Partial<Parameters<typeof itemSession>[0]> = {}): Parameters<typeof itemSession>[0] => ({ item, ticketItems: [item], ticket: { claimKey: null }, approval: null, provider: 'claude', ticketSessions: [{ id: 's1', workItemId: 4, state: 'idle' }], ...over });

  it('starts with the trimmed message in the chosen provider, else the work item’s, and the trimmed model chosen, else none', () => {
    expect(itemSession(records(), ASK)).toEqual({ changes: { prompt: 'Look at the logs.', provider: 'claude', model: null, reopened: null, approval: null, stop: [] } });
    expect(itemSession(records(), { ...ASK, provider: 'codex' })).toEqual({ changes: { prompt: 'Look at the logs.', provider: 'codex', model: null, reopened: null, approval: null, stop: [] } });
    expect(itemSession(records(), { ...ASK, provider: 'codex', model: ' gpt-5.5 ' })).toEqual({ changes: { prompt: 'Look at the logs.', provider: 'codex', model: 'gpt-5.5', reopened: null, approval: null, stop: [] } });
  });

  it('starts in a work item not started, in progress, blocked, ready for review or failed, as it is', () => {
    for (const status of ['unstarted', 'running', 'blocked', 'finished', 'failed'] as const) {
      expect(itemSession(records({ item: { id: 4, status } }), ASK)).toMatchObject({ changes: { reopened: null } });
    }
  });

  it("stops the ticket's sessions in a turn, of any of its work items, before it starts, and refuses when one is in a turn again after that stop", () => {
    const ticketSessions = [
      { id: 'old', workItemId: 2, state: 'running' as const },
      { id: 'idle', workItemId: 4, state: 'idle' as const },
      { id: 'asks', workItemId: 4, state: 'waiting' as const },
      { id: 'new', workItemId: 4, state: 'starting' as const },
      { id: 'gone', workItemId: 4, state: 'ended' as const },
    ];

    expect(itemSession(records({ ticketSessions }), ASK)).toMatchObject({ changes: { stop: [{ id: 'old', workItemId: 2 }, { id: 'asks', workItemId: 4 }, { id: 'new', workItemId: 4 }] } });
    expect(itemSession(records({ ticketSessions }), { ...ASK, afterStop: true })).toEqual({ refused: IN_TURN_AGAIN });
    expect(itemSession(records(), { ...ASK, afterStop: true })).toMatchObject({ changes: { stop: [] } });
    // A run that holds the approval would return to it when stopped, which refuses the new session, so it is not stopped.
    expect(itemSession(records({ ticketSessions, item: { id: 4, status: 'running' }, approval: { state: 'pending' } }), ASK)).toEqual({ refused: HOLDS_APPROVAL });
    expect(itemSession(records({ item: { id: 4, status: 'running' }, approval: { state: 'pending' } }), ASK)).toMatchObject({ changes: { stop: [] } });
  });

  it("Continue on another provider… also stops the work item's own sessions that have not ended, in any state, and refuses when one runs again", () => {
    const carried = { ...ASK, carried: { label: 'Codex', messages: 4, tokens: 900 } };
    const ticketSessions = [
      { id: 'other', workItemId: 2, state: 'idle' as const },
      { id: 'idle', workItemId: 4, state: 'idle' as const },
      { id: 'failed', workItemId: 4, state: 'failed' as const },
      { id: 'gone', workItemId: 4, state: 'ended' as const },
    ];

    expect(itemSession(records({ ticketSessions }), carried)).toMatchObject({ changes: { stop: [{ id: 'idle', workItemId: 4 }, { id: 'failed', workItemId: 4 }] } });
    expect(itemSession(records({ ticketSessions }), { ...carried, afterStop: true })).toEqual({ refused: RUNS_AGAIN });
    expect(itemSession(records({ ticketSessions: [{ id: 'old', workItemId: 2, state: 'running' }] }), { ...carried, afterStop: true })).toEqual({ refused: IN_TURN_AGAIN });
    expect(itemSession(records({ ticketSessions: [ticketSessions[3]!] }), { ...carried, afterStop: true })).toMatchObject({ changes: { stop: [] } });
  });

  it('Continue on another provider… starts while the work item awaits approval, and its session holds the approval, but not during triage, the queue or setup', () => {
    const carried = { ...ASK, carried: { label: 'Codex', messages: 4, tokens: 900 } };
    const awaiting = { id: 4, status: 'awaiting-approval' as const };
    const idle = [{ id: 'idle', workItemId: 4, state: 'idle' as const }];

    expect(itemSession(records({ item: awaiting, approval: { state: 'none' }, ticketSessions: idle }), carried)).toMatchObject({ changes: { stop: [{ id: 'idle', workItemId: 4 }] } });
    expect(itemSession(records({ item: awaiting, approval: { state: 'none' }, ticketSessions: [{ id: 'idle', workItemId: 4, state: 'ended' }] }), { ...carried, afterStop: true })).toMatchObject({ changes: { approval: 'pending', reopened: null, stop: [] } });
    // A run that holds the approval is stopped, which returns the work item to the approval the new session then holds.
    expect(itemSession(records({ item: { id: 4, status: 'running' }, approval: { state: 'pending' }, ticketSessions: [{ id: 'run', workItemId: 4, state: 'running' }] }), carried)).toMatchObject({ changes: { stop: [{ id: 'run', workItemId: 4 }] } });
    expect(itemSession(records({ item: { id: 4, status: 'running' }, ticketSessions: [] }), carried)).toMatchObject({ changes: { approval: null } });

    for (const status of ['triaging', 'queued', 'setup'] as const) {
      expect(itemSession(records({ item: { id: 4, status } }), carried)).toEqual({ refused: CARRIED_SESSION_STATUS });
    }
  });

  it('returns a done work item to In progress, clearing what Reopen clears, and holds an approval it kept during the run', () => {
    const done = { id: 4, status: 'done' as const };
    const cleared = { doneAt: null, doneReason: null, arrivedAt: null, warning: null, unassignedAt: null };

    expect(itemSession(records({ item: done, ticketItems: [done] }), ASK)).toMatchObject({ changes: { reopened: { patch: cleared }, approval: null } });
    expect(itemSession(records({ item: done, ticketItems: [done], approval: { state: 'kept' } }), ASK)).toMatchObject({ changes: { reopened: { patch: cleared }, approval: 'pending' } });
  });

  it('refuses a blank message, work the server runs or an approval waits on, a done work item Reopen refuses, a claimed one not started, and an unknown one', () => {
    expect(itemSession(records(), { ...ASK, prompt: ' ' })).toEqual({ refused: 'Write the first message of the new conversation.' });

    for (const status of ['triaging', 'queued', 'setup', 'awaiting-approval'] as const) {
      expect(itemSession(records({ item: { id: 4, status } }), ASK)).toEqual({ refused: ITEM_SESSION_STATUS });
    }

    expect(itemSession(records({ item: { id: 4, status: 'done' }, ticketItems: [{ id: 4, status: 'done' }, { id: 7, status: 'running' }] }), ASK)).toEqual({ refused: 'Only the latest work item of a ticket with no open work item can be reopened.' });
    expect(itemSession(records({ item: { id: 4, status: 'done' }, ticketItems: [{ id: 4, status: 'done' }], ticket: { claimKey: 'assignment-1' } }), ASK)).toEqual({ refused: "Another session claims the ticket's assignment." });
    expect(itemSession(records({ item: { id: 4, status: 'unstarted' }, ticket: { claimKey: 'assignment-1' } }), ASK)).toEqual({ refused: "Another session claims the ticket's assignment." });
    // A claim does not hold back work that has started.
    expect(itemSession(records({ ticket: { claimKey: 'assignment-1' } }), ASK)).toHaveProperty('changes');
    expect(itemSession(records({ item: null, ticket: null }), ASK)).toEqual({ refused: 'Unknown work item 4.' });
  });
});
