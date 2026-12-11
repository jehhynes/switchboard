import { describe, expect, it } from 'vitest';
import { activeSession, adhocLabel, BACKGROUND_DETAIL, backgroundCounts, backgroundDetail, backgroundLabel, blocksOnYou, failedAtTriage, groupOf, holdsSlot, inReview, markOf, needsYou, QUESTION_CARD, reviewOrder, sessionIcon, triageLabel, turnOf, waitingInBackground, waitsOnCard } from '../group.js';
import { MARK_ICONS, MARK_TONES, SESSION_ICONS, SESSION_TONES } from '@volant/shared/list/marks';
import type { SessionOutcome, SessionState, WorkItemStatus } from '../../model.js';
import type { DoneReason } from '@volant/shared/list/marks';

/** What a provider's view says a session in `state` waits on, with no permission or start prompt. */
const view = (state: SessionState) => ({ waitsOn: state === 'waiting' ? ('question' as const) : null });
const item = (status: WorkItemStatus, ...states: SessionState[]) => ({
  status,
  readyAt: null as number | null,
  sessions: states.map((state) => ({ state, outcome: null as SessionOutcome | null, view: view(state) })),
  triage: null as { error: string | null } | null,
});
/** A work item whose latest triage failed. */
const triageFailed = (status: WorkItemStatus, readyAt: number | null = null) => ({ ...item(status), readyAt, triage: { error: 'Timed out.' } });
/** A work item whose latest session Open in Claude stopped. */
const opened = (status: WorkItemStatus) => ({ ...item(status), sessions: [{ state: 'ended' as SessionState, outcome: 'opened' as SessionOutcome | null, view: view('ended') }] });
const ready = (status: WorkItemStatus, ...states: SessionState[]) => ({ ...item(status, ...states), readyAt: 1000 });

describe('background work after a turn', () => {
  it('counts each kind in the detail and reads it back', () => {
    const detail = backgroundDetail({ agents: 3, shells: 1, other: 2 });

    expect(detail).toBe(`${BACKGROUND_DETAIL}: 3 agents, 1 shell, 2 other tasks`);
    expect(backgroundCounts({ state: 'running', stateDetail: detail })).toEqual({ agents: 3, shells: 1, other: 2 });
    expect(backgroundCounts({ state: 'running', stateDetail: backgroundDetail({ agents: 1, shells: 0, other: 0 }) })).toEqual({ agents: 1, shells: 0, other: 0 });
    expect(backgroundCounts({ state: 'running', stateDetail: backgroundDetail({ agents: 0, shells: 2, other: 0 }) })).toEqual({ agents: 0, shells: 2, other: 0 });
  });

  it('reads a background detail without counts', () => {
    expect(backgroundDetail({ agents: 0, shells: 0, other: 0 })).toBe(BACKGROUND_DETAIL);
    expect(backgroundCounts({ state: 'running', stateDetail: BACKGROUND_DETAIL })).toEqual({ agents: 0, shells: 0, other: 0 });
  });

  it('finds no background work in a working, waiting or idle session', () => {
    const detail = backgroundDetail({ agents: 1, shells: 0, other: 0 });

    expect(backgroundCounts({ state: 'running', stateDetail: null })).toBeNull();
    expect(backgroundCounts({ state: 'idle', stateDetail: detail })).toBeNull();
    expect(backgroundCounts({ state: 'waiting', stateDetail: 'permission-prompt' })).toBeNull();
    expect(backgroundCounts({ state: 'running', stateDetail: `${BACKGROUND_DETAIL}s` })).toBeNull();
    expect(backgroundCounts(null)).toBeNull();
  });

  it('labels the line', () => {
    expect(backgroundLabel({ agents: 3, shells: 0, other: 0 })).toBe('3 agents running');
    expect(backgroundLabel({ agents: 1, shells: 0, other: 0 })).toBe('1 agent running');
    expect(backgroundLabel({ agents: 1, shells: 2, other: 0 })).toBe('1 agent · 2 shells running');
    expect(backgroundLabel({ agents: 0, shells: 0, other: 1 })).toBe('1 background task running');
    expect(backgroundLabel({ agents: 2, shells: 0, other: 1 })).toBe('2 agents · 1 other task running');
    expect(backgroundLabel({ agents: 0, shells: 0, other: 0 })).toBe('Background tasks running');
  });
});

describe('inReview', () => {
  it('holds a ready work item whatever its sessions, and none that is done, unstarted, triaging, failed at triage or never ready', () => {
    expect(['awaiting-approval', 'finished', 'running', 'queued', 'blocked', 'failed'].map((status) => inReview(ready(status as WorkItemStatus)))).toEqual([true, true, true, true, true, true]);
    expect(['done', 'unstarted', 'triaging'].map((status) => inReview(ready(status as WorkItemStatus)))).toEqual([false, false, false]);
    expect(inReview(triageFailed('failed', 1000))).toBe(false);
    expect(inReview(item('finished'))).toBe(false);
  });
});

describe('groupOf', () => {
  it('checks Done, then Unstarted, then Ready for review, then Blocked on you, then In progress', () => {
    expect(groupOf(item('done', 'waiting'))).toBe('done');
    expect(groupOf(ready('done'))).toBe('done');
    expect(groupOf(item('triaging'))).toBe('unstarted');
    expect(groupOf(item('unstarted'))).toBe('unstarted');
    expect(groupOf(item('queued'))).toBe('unstarted');
    expect(['blocked', 'failed'].map((status) => groupOf(item(status as WorkItemStatus)))).toEqual(['blocked', 'blocked']);
    // A ready work item stays in Ready for review through a block, a failure and a question.
    expect(['blocked', 'failed'].map((status) => groupOf(ready(status as WorkItemStatus)))).toEqual(['review', 'review']);
    expect(groupOf(item('running', 'ended', 'waiting'))).toBe('blocked');
    expect(groupOf(ready('awaiting-approval', 'waiting'))).toBe('review');
    expect(groupOf(item('queued', 'waiting'))).toBe('blocked');
    expect(groupOf(opened('running'))).toBe('blocked');
    expect(groupOf({ ...opened('awaiting-approval'), readyAt: 1000 })).toBe('review');
    expect(groupOf(opened('done'))).toBe('done');
    // Approve while the slots are full, or Retry, moves on from the opened question.
    expect(groupOf({ ...opened('queued'), readyAt: 1000 })).toBe('review');
    expect(groupOf(opened('queued'))).toBe('unstarted');
    expect(['awaiting-approval', 'finished', 'running', 'setup', 'queued'].map((status) => groupOf(ready(status as WorkItemStatus, 'running')))).toEqual([
      'review',
      'review',
      'review',
      'review',
      'review',
    ]);
    expect(['setup', 'running'].map((status) => groupOf(item(status as WorkItemStatus, 'ended', 'running')))).toEqual(['progress', 'progress']);
  });

  it('keeps a work item that failed at triage in Unstarted, ready or not, and a failure after triage in Blocked on you', () => {
    expect(failedAtTriage(triageFailed('failed'))).toBe(true);
    expect(failedAtTriage(triageFailed('triaging'))).toBe(false);
    expect(failedAtTriage({ ...item('failed'), triage: { error: null } })).toBe(false);
    expect(failedAtTriage(item('failed'))).toBe(false);
    expect(groupOf(triageFailed('failed'))).toBe('unstarted');
    expect(groupOf(triageFailed('failed', 1000))).toBe('unstarted');
    expect(groupOf({ ...item('failed'), triage: { error: null } })).toBe('blocked');
    expect(groupOf({ ...ready('failed'), triage: { error: null } })).toBe('review');
  });
});

describe('a question card waiting on its answer', () => {
  const card = (status: WorkItemStatus, readyAt: number | null = null) => ({ ...item(status), readyAt, sessions: [{ state: 'idle' as SessionState, outcome: null, stateDetail: QUESTION_CARD, view: view('idle') }], doneReason: null, approvalSends: false, ticket: { snoozed: false } });

  it('marks a running work item Answer a question, the operator\'s turn, in Blocked on you or Ready for review, holding no slot', () => {
    expect(waitsOnCard({ state: 'idle', stateDetail: QUESTION_CARD })).toBe(true);
    expect(waitsOnCard({ state: 'running', stateDetail: QUESTION_CARD })).toBe(false);
    expect(waitsOnCard({ state: 'idle' })).toBe(false);
    expect(groupOf(card('running'))).toBe('blocked');
    expect(groupOf(card('running', 1000))).toBe('review');
    expect(markOf(card('running'))).toBe('question');
    expect(needsYou(card('running'))).toBe(true);
    expect(holdsSlot(card('running'))).toBe(false);
  });

  it('is no question once the work item has moved on', () => {
    expect(markOf(card('blocked'))).toBe('blocked');
    expect(markOf(card('awaiting-approval'))).toBe('review');
    expect(markOf(card('done'))).toBe('done-session');
  });
});

describe('turnOf', () => {
  it.each(['idle', 'ended'] as const)('gives a prompted interactive conversation no turn when its session is %s', (state) => {
    const conversation = { ...item('running', state), interactive: true };
    expect(turnOf(conversation)).toBeNull();
  });

  it('leaves an idle promptless standalone session without a turn until it runs a turn', () => {
    for (const state of ['idle', 'ended'] as const) {
      const conversation = { ...item('running', state), sessions: [{ state, outcome: null, promptless: true, view: view(state) }], doneReason: null, approvalSends: false, ticket: { snoozed: false } };
      expect(groupOf(conversation)).toBe('progress');
      expect(markOf(conversation)).toBe('idle');
      expect(turnOf(conversation)).toBeNull();
      expect(markOf({ ...conversation, sessions: [{ state: 'running', outcome: null, promptless: true, view: view('running') }] })).toBe('running');
      expect(turnOf({ ...conversation, sessions: [{ state: 'running', outcome: null, promptless: true }] })).toBe('agent');
      expect(markOf({ ...conversation, sessions: [{ state: 'waiting', outcome: null, promptless: true, view: view('waiting') }] })).toBe('question');
      expect(markOf({ ...conversation, status: 'blocked' })).toBe('blocked');
      expect(markOf({ ...conversation, status: 'done' })).toBe('done-session');
      expect(markOf({ ...conversation, sessions: [{ state, outcome: null, promptless: false, view: view(state) }] })).toBe('running');
    }
  });
  it("is the operator's in Blocked on you and on work awaiting review, else the agent's, and none outside the active groups", () => {
    expect(turnOf(item('failed'))).toBe('operator');
    expect(turnOf(item('running', 'waiting'))).toBe('operator');
    expect(turnOf(ready('awaiting-approval'))).toBe('operator');
    expect(turnOf(ready('finished'))).toBe('operator');
    expect(['blocked', 'failed'].map((status) => turnOf(ready(status as WorkItemStatus)))).toEqual(['operator', 'operator']);
    expect(turnOf(ready('running', 'waiting'))).toBe('operator');
    expect(turnOf(ready('running', 'running'))).toBe('agent');
    expect(turnOf(ready('queued'))).toBe('agent');
    expect(turnOf(item('running', 'running'))).toBe('agent');
    expect(turnOf(item('unstarted'))).toBeNull();
    expect(turnOf(triageFailed('failed'))).toBeNull();
    expect(turnOf(ready('done'))).toBeNull();
  });

  it('needsYou leaves out a snoozed work item', () => {
    expect(needsYou({ ...ready('awaiting-approval'), ticket: { snoozed: false } })).toBe(true);
    expect(needsYou({ ...ready('awaiting-approval'), ticket: { snoozed: true } })).toBe(false);
    expect(needsYou({ ...ready('running', 'running'), ticket: { snoozed: false } })).toBe(false);
    expect(needsYou({ ...triageFailed('failed'), ticket: { snoozed: false } })).toBe(false);
    expect(needsYou({ ...item('failed'), ticket: { snoozed: false } })).toBe(true);
  });
});

describe('holdsSlot', () => {
  it('holds a slot only while the work item runs and its session is not waiting', () => {
    expect(holdsSlot(item('running', 'running'))).toBe(true);
    expect(holdsSlot(item('setup', 'running'))).toBe(true);
    expect(holdsSlot(item('running', 'waiting'))).toBe(false);
    expect(holdsSlot(opened('running'))).toBe(false);
    expect(['queued', 'awaiting-approval', 'finished', 'blocked', 'failed', 'done'].map((status) => holdsSlot(item(status as WorkItemStatus, 'idle')))).toEqual([
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
  });
});

describe('reviewOrder', () => {
  it('sorts by readyAt, oldest first, then by ID', () => {
    const rows = [
      { id: 1, readyAt: 300 },
      { id: 2, readyAt: 100 },
      { id: 3, readyAt: 500 },
      { id: 4, readyAt: 100 },
    ];

    expect(rows.sort(reviewOrder).map((row) => row.id)).toEqual([2, 4, 1, 3]);
  });
});

describe('markOf', () => {
  const marked = (status: WorkItemStatus, states: SessionState[] = [], patch: { approvalSends?: boolean; doneReason?: DoneReason | null; readyAt?: number | null } = {}) =>
    markOf({ ...item(status, ...states), approvalSends: false, doneReason: null, ...patch });

  it('gives what the operator must do in Blocked on you, a question first', () => {
    expect(marked('awaiting-approval', ['waiting'], { approvalSends: true, readyAt: 1 })).toBe('question');
    expect(marked('running', ['ended', 'waiting'])).toBe('question');
    // The provider's view says a waiting session waits on a permission prompt.
    expect(markOf({ ...item('running'), sessions: [{ state: 'waiting', outcome: null, view: { waitsOn: 'permission' } }], approvalSends: false, doneReason: null })).toBe('permission');
    expect(markOf({ ...opened('running'), approvalSends: false, doneReason: null })).toBe('question');
    expect(markOf({ ...opened('failed'), approvalSends: false, doneReason: null })).toBe('failed');
    expect(marked('blocked')).toBe('blocked');
    expect(marked('failed')).toBe('failed');
    expect(['blocked', 'failed'].map((status) => marked(status as WorkItemStatus, [], { readyAt: 1 }))).toEqual(['blocked', 'failed']);
  });

  it('gives the review to do or the phase in Ready for review', () => {
    expect(marked('awaiting-approval', [], { readyAt: 1 })).toBe('review');
    expect(marked('awaiting-approval', [], { approvalSends: true, readyAt: 1 })).toBe('send');
    expect(marked('finished', ['idle'], { readyAt: 1 })).toBe('finished');
    expect(marked('running', ['running'], { readyAt: 1 })).toBe('running');
    expect(marked('queued', [], { readyAt: 1 })).toBe('queued');
  });

  it('gives the phase in In progress, Triaging, Failed or none in Unstarted, and how Done ended', () => {
    expect(['setup', 'running'].map((status) => marked(status as WorkItemStatus, ['running']))).toEqual(['setup', 'running']);
    expect(marked('queued')).toBe('queued');
    expect(marked('queued', ['waiting'])).toBe('question');
    expect(marked('triaging')).toBe('triaging');
    expect(markOf({ ...triageFailed('failed'), approvalSends: false, doneReason: null })).toBe('failed');
    expect(marked('unstarted')).toBeNull();
    expect(marked('done', ['waiting'])).toBe('done-session');
    expect(marked('done', [], { doneReason: 'session' })).toBe('done-session');
    expect(marked('done', [], { doneReason: 'operator' })).toBe('done-operator');
    expect(marked('done', [], { doneReason: 'unassigned' })).toBe('done-unassigned');
  });
});

describe('activeSession', () => {
  it('returns the latest session while it has not ended, or null, ignoring an earlier session left open', () => {
    const latest = { state: 'running' as const };
    expect(activeSession({ sessions: [{ state: 'idle' as const }, latest] })).toBe(latest);
    expect(activeSession(item('running', 'ended', 'idle'))).toEqual({ state: 'idle', outcome: null, view: view('idle') });
    expect(activeSession(item('blocked', 'idle', 'ended'))).toBeNull();
    expect(activeSession(item('unstarted'))).toBeNull();
  });
});

describe('triageLabel', () => {
  it('names the source\'s namespace, or plain triage without one', () => {
    expect(triageLabel('github', { github: 'dev' })).toBe('dev:triage');
    expect(triageLabel('github', { github: '' })).toBe('triage');
    expect(triageLabel('zoho', { github: 'dev' })).toBe('triage');
  });
});

describe('adhocLabel', () => {
  it('names an ad-hoc work item by how it was made, including one an earlier server made for a registered session', () => {
    expect(adhocLabel({ prompted: true })).toBe('ad-hoc');
    expect(adhocLabel({ prompted: false })).toBe('registered');
    // A standalone session, with or without a first message, is not a registered session or an ad-hoc prompt.
    expect(adhocLabel({ prompted: false, interactive: true })).toBe('session');
    expect(adhocLabel({ prompted: true, interactive: true })).toBe('session');
  });
});

describe('sessionIcon', () => {
  it('draws each session state with the icon of the mark that means the same, and keeps check for Done', () => {
    expect(SESSION_ICONS[sessionIcon('running')]).toBe(`${MARK_ICONS.running}~spin`);
    expect(SESSION_ICONS[sessionIcon('starting')]).toBe(`${MARK_ICONS.running}~spin`);
    expect(SESSION_ICONS[sessionIcon('waiting', 'question')]).toBe(MARK_ICONS.question);
    expect(SESSION_ICONS[sessionIcon('waiting', 'start-prompt')]).toBe(MARK_ICONS.question);
    expect(SESSION_ICONS[sessionIcon('waiting', 'permission')]).toBe(MARK_ICONS.permission);
    expect(SESSION_ICONS[sessionIcon('idle')]).toBe(MARK_ICONS.idle);
    expect(SESSION_ICONS[sessionIcon('failed')]).toBe(MARK_ICONS.failed);
    expect(SESSION_ICONS[sessionIcon('idle', null, true)]).toBe(MARK_ICONS.limited);
    expect(SESSION_ICONS[sessionIcon('ended')]).toBe('stop-circle');
    // Colour only where the operator is needed, a limit holds the session, or it failed.
    expect(Object.entries(SESSION_TONES).filter(([, tone]) => tone !== 'muted')).toEqual([['question', 'attention'], ['permission', 'attention'], ['limited', 'attention'], ['failed', 'error']]);
    expect(Object.entries(MARK_TONES).filter(([, tone]) => tone !== 'muted').map(([mark]) => mark)).toEqual(['question', 'permission', 'send', 'blocked', 'failed', 'limited']);
    expect(SESSION_ICONS[sessionIcon(null)]).toBe('circle-slash');
    expect(Object.values(SESSION_ICONS)).not.toContain(MARK_ICONS['done-session']);
  });

  it('gives no two session states the same icon unless they mean the same, starting and running both being at work', () => {
    const icons = Object.entries(SESSION_ICONS).filter(([kind]) => kind !== 'starting').map(([, icon]) => icon);

    expect(new Set(icons).size).toBe(icons.length);
  });
});

describe('a background session waiting on the operator', () => {
  // The earlier session waits on a prompt in its turn after a reply made another session the work item's.
  const permission = { state: 'waiting' as SessionState, outcome: null as SessionOutcome | null, view: { waitsOn: 'permission' as const } };

  it('puts the work item in Blocked on you, ahead of Ready for review, on the operator\'s turn, with its prompt as the mark', () => {
    const running = { ...item('running', 'waiting', 'running'), sessions: [permission, ...item('running', 'running').sessions] };

    expect(waitingInBackground(running)).toBe(permission);
    expect([groupOf(running), blocksOnYou(running), turnOf(running), markOf({ ...running, interactive: false, doneReason: null, approvalSends: false })]).toEqual(['blocked', true, 'operator', 'permission']);
    expect(groupOf({ ...running, readyAt: 1000 })).toBe('blocked');
    // A question prompt marks a question.
    expect(markOf({ ...item('finished', 'waiting', 'idle'), interactive: false, doneReason: null, approvalSends: false })).toBe('question');
  });

  it('wakes an idle standalone session\'s work item, which otherwise has no turn', () => {
    const standalone = { ...item('running', 'waiting', 'idle'), interactive: true };

    expect(turnOf(standalone)).toBe('operator');
    expect(turnOf({ ...item('running', 'ended', 'idle'), interactive: true })).toBeNull();
  });

  it('leaves the current session to decide the concurrency slot, and a done work item done', () => {
    const running = item('running', 'waiting', 'running');

    // Only the current session holds a slot, and it is not waiting.
    expect(holdsSlot(running)).toBe(true);
    expect(holdsSlot(item('running', 'running', 'waiting'))).toBe(false);
    expect(waitingInBackground(item('done', 'waiting', 'ended'))).toBeNull();
    expect(groupOf(item('done', 'waiting', 'ended'))).toBe('done');
    // The current session waiting is no background wait.
    expect(waitingInBackground(item('running', 'ended', 'waiting'))).toBeNull();
  });
});
