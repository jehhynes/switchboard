import { describe, expect, it } from 'vitest';
import { groupOf } from '../../../../domain/src/list/group.js';
import { usedSlots } from '../../../../domain/src/transitions/starts.js';
import { liveSessions } from '../../transitions/startsStore.js';
import { HOUR, Harness, MINUTE, T0, issue, playbooks, settings } from './flowHarness.js';

// dev:question offers approval and done, so a resumed run can finish either way.
const QUESTION = { 'dev:question': { description: 'Answer a question', reports: ['approval', 'done'], template: 'Answer {{ticket.title}}.' } };

/** Polls, triages and starts issue `key` as work item `id` with dev:question, returning its session. */
function running(h: Harness, key: string, id: number): string {
  const [triage] = h.poll(...[...h.store.work.tickets('github').filter((ticket) => ticket.assigned).map((ticket) => issue(ticket.sourceKey)), issue(key)]);
  h.triaged(triage, 'dev:question');

  return h.started(h.act({ type: 'start', workItemId: id })[0]);
}

/** Work item `id` reports an approval at the harness's time, and its turn ends. */
function ready(h: Harness, key: string, id: number): string {
  const session = running(h, key, id);

  h.report(session, { kind: 'approval', prompt: '/publish', summary: 'Ready.', report: null });
  h.act({ type: 'state-observed', sessionId: session, state: 'idle', detail: null });
  h.act({ type: 'stop-succeeded', sessionId: session, reason: 'release' });

  return session;
}

function groupOfItem(h: Harness, id: number) {
  return groupOf({ ...h.item(id), sessions: h.store.sessions.sessionsFor(id), triage: h.store.work.triagesFor(id).at(-1) ?? null });
}

describe('readyAt (PRD R27)', () => {
  it('is set by the first approval report and kept in Ready for review through Approve, a question, a stop and a snooze', () => {
    const h = new Harness({ playbooks: playbooks(undefined, QUESTION), settings: settings({ sessions: { concurrency: 2 } }) });
    const session = running(h, '1', 1);

    expect(h.item(1).readyAt).toBeNull();
    h.now = T0 + HOUR;
    h.report(session, { kind: 'approval', prompt: '/publish', summary: 'Ready.', report: null });
    expect(h.item(1)).toMatchObject({ status: 'awaiting-approval', readyAt: T0 + HOUR });

    // Resumed with a question, the run keeps its approval until its turn ends, without moving readyAt.
    h.act({ type: 'state-observed', sessionId: session, state: 'idle', detail: null });
    h.now = T0 + 2 * HOUR;
    h.act({ type: 'state-observed', sessionId: session, state: 'running', detail: null });
    expect(h.item(1)).toMatchObject({ status: 'running', readyAt: T0 + HOUR });
    expect(h.approval(1)).toMatchObject({ state: 'pending' });
    expect(groupOfItem(h, 1)).toBe('review');
    h.act({ type: 'state-observed', sessionId: session, state: 'waiting', detail: null });
    expect(groupOfItem(h, 1)).toBe('review');
    expect(h.item(1)).toMatchObject({ status: 'running', readyAt: T0 + HOUR });
    expect(h.approval(1)).toMatchObject({ state: 'pending' });
    h.act({ type: 'state-observed', sessionId: session, state: 'idle', detail: null });
    expect(h.item(1)).toMatchObject({ status: 'awaiting-approval', readyAt: T0 + HOUR });

    h.act({ type: 'snooze', ticketId: 1, until: null });
    h.act({ type: 'restore', ticketId: 1 });
    expect(h.item(1).readyAt).toBe(T0 + HOUR);

    h.now = T0 + 3 * HOUR;
    const approved = h.started(h.act({ type: 'approve', workItemId: 1 }).find((action) => action.type === 'start-session'));
    expect(h.item(1)).toMatchObject({ status: 'running', readyAt: T0 + HOUR });
    h.act({ type: 'stop', workItemId: 1 });
    h.act({ type: 'stop-succeeded', sessionId: approved, reason: 'operator' });
    expect(h.item(1)).toMatchObject({ status: 'blocked', readyAt: T0 + HOUR });
    expect(groupOfItem(h, 1)).toBe('review');
  });

  it('keeps an approved work item queued for a slot in Ready for review, holding no slot until it starts (PRD R38)', () => {
    const h = new Harness({ playbooks: playbooks(undefined, QUESTION), settings: settings({ sessions: { concurrency: 1 } }) });
    const first = ready(h, '1', 1);
    const other = running(h, '2', 2);

    expect(h.act({ type: 'approve', workItemId: 1 })).toEqual([]);
    expect(h.item(1).status).toBe('queued');
    expect(groupOfItem(h, 1)).toBe('review');
    expect(usedSlots(liveSessions(h.store))).toBe(1);

    h.act({ type: 'roster', sessions: [] });
    expect(h.item(2).status).toBe('blocked');
    expect(h.store.sessions.session(first)?.state).toBe('ended');
    expect(h.store.sessions.sessionsFor(1)).toHaveLength(2);
    expect(h.item(1).status).toBe('running');
    expect(h.store.sessions.session(other)?.state).toBe('ended');
  });

  it('starts empty on a new work item for a returned ticket (PRD R51)', () => {
    const h = new Harness({ playbooks: playbooks(undefined, QUESTION) });
    ready(h, '1', 1);
    h.act({ type: 'mark-done', workItemId: 1 });
    h.poll(issue('1', false));
    h.poll(issue('1'));

    expect(h.store.work.workItem(2)).toMatchObject({ ticketId: 1, readyAt: null });
  });
});
