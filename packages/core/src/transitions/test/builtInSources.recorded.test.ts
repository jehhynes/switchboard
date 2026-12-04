import { afterAll, describe, expect, it } from 'vitest';
import type { FlowEvent } from '../flow.js';
import type { ScheduleSettings } from '../../settings/settings.js';
import { Harness, issue, MINUTE, playbooks, settings } from './flowHarness.js';

// What prompts, New session, registered sessions, ticket reports and schedules write to the store: tickets, work items, sessions, each
// event's detail, fact, refusal and changes, and the schedules' state, with each event's refusal and actions (PRD R6, R81, R82, R83, R122).
// Recorded before their transitions left the flow, so each writes the same after.

const OPS = {
  'ops:cleanup': { description: 'Remove finished worktrees', autoStart: true, workdir: 'repoRoot', reports: ['done'], template: '/cleanup-worktrees {{ticket.sourceKey}}' },
  'ops:review': { description: 'Measure review outcomes', reports: ['done'], template: '/performance-self-review' },
};

const WEEKLY: ScheduleSettings = { playbook: 'ops:cleanup', repoRoot: 'D:/git/widgets', every: 'week', day: 'fri', at: 12 * 60 };
const BY_HAND: ScheduleSettings = { playbook: 'ops:review', repoRoot: 'D:/git/research', every: null, day: null, at: null };
const BROKEN: ScheduleSettings = { playbook: 'ops:missing', repoRoot: 'D:/git/widgets', every: null, day: null, at: null };

// Local times, because schedules run at their time where the operator is, in the zone the fixture was recorded in, whatever the machine's.
// Thursday 15 October 2026.
const zone = process.env['TZ'];
process.env['TZ'] = 'America/New_York';

afterAll(() => {
  if (zone === undefined) {
    delete process.env['TZ'];
  } else {
    process.env['TZ'] = zone;
  }
});

const at = (day: number, hour: number, minute = 0) => new Date(2026, 9, day, hour, minute).getTime();

function recordedRun(): { h: Harness; results: unknown[] } {
  const h = new Harness({ settings: settings({ schedules: { cleanup: WEEKLY, review: BY_HAND, broken: BROKEN } }), playbooks: playbooks(undefined, OPS) });
  const results: unknown[] = [];
  const send = (event: FlowEvent) => {
    const { refused, actions } = h.send(event);

    results.push({ event: event.type, refused, actions: actions.map((action) => ({ type: action.type, ...('sessionId' in action ? { sessionId: action.sessionId } : {}), ...('workItemId' in action ? { workItemId: action.workItemId } : {}) })) });
    h.now += MINUTE;
  };

  h.now = at(15, 10);
  // Typed prompts (PRD R6): refused ones, one waiting for Start in another provider with a model, one queued.
  send({ type: 'adhoc', prompt: '  \n ', repoRoot: 'D:/git/widgets' });
  send({ type: 'adhoc', prompt: 'Fix it', repoRoot: '' });
  send({ type: 'adhoc', prompt: 'Fix it', repoRoot: 'D:/git/widgets', provider: 'acme' });
  send({ type: 'adhoc', prompt: 'Rename the badge\nEverywhere.', repoRoot: 'D:/git/widgets', provider: 'codex', model: ' gpt-5 ' });
  send({ type: 'adhoc', prompt: 'Tidy the docs', repoRoot: 'D:/git/widgets', start: true });
  // Standalone sessions (PRD R122): refused, with a prompt and a model, and empty in Codex.
  send({ type: 'new-session', repoRoot: '' });
  send({ type: 'new-session', repoRoot: 'D:/scratch', model: 'opus', prompt: 'Explain the inbox badge to me' });
  send({ type: 'new-session', repoRoot: 'D:/scratch', provider: 'codex' });
  // A registered session (PRD R81), refused with no title and again once known.
  send({ type: 'register', provider: 'claude', nativeSessionId: 'native-r', shortId: 'rrr00000', cwd: 'D:/git/widgets', title: ' ' });
  send({ type: 'register', provider: 'claude', nativeSessionId: 'native-r', shortId: 'rrr00000', cwd: 'D:/git/widgets', title: 'Prepare fix' });
  send({ type: 'register', provider: 'claude', nativeSessionId: 'native-r', shortId: 'rrr00000', cwd: 'D:/git/widgets', title: 'Prepare fix' });
  const registered = h.store.sessions.sessionByNativeId('native-r')!.id;

  // Ticket reports (PRD R83): onto a ticket with work, refused; with a playbook of another namespace, refused; onto a bare ticket a poll
  // stored, which gives way; again after a lost reply; and from the moved ticket to another, refused.
  h.poll(issue('90'));
  h.poll();
  h.poll(issue('91', false));
  send({ type: 'ticket', sessionId: registered, source: 'github', sourceKey: '90', ref: '#90', repo: '', title: 'Issue 90', url: 'https://github.com/acme/widgets/issues/90', playbook: null });
  send({ type: 'ticket', sessionId: registered, source: 'zoho', sourceKey: '7', ref: '#7', repo: '', title: 'Case 7', url: 'https://desk.example.com/7', playbook: 'dev:question' });
  send({ type: 'ticket', sessionId: registered, source: 'github', sourceKey: '91', ref: '#91', number: '91', repo: '', title: 'Issue 91', url: 'https://github.com/acme/widgets/issues/91', playbook: 'dev:question' });
  send({ type: 'ticket', sessionId: registered, source: 'github', sourceKey: '91', ref: '#91', number: '91', repo: '', title: 'Issue 91', url: 'https://github.com/acme/widgets/issues/91', playbook: 'dev:question' });
  send({ type: 'ticket', sessionId: registered, source: 'github', sourceKey: '92', ref: '#92', repo: '', title: 'Issue 92', url: 'https://github.com/acme/widgets/issues/92', playbook: null });

  // Schedules (PRD R82): first seen, Run now for an unknown and a broken one, a due run, Run now while it is open after its playbook's
  // description changed, a time skipped while it is open, a removed schedule, and one added again.
  send({ type: 'tick' });
  send({ type: 'run-schedule', name: 'nightly' });
  send({ type: 'run-schedule', name: 'broken' });
  send({ type: 'run-schedule', name: 'review' });
  h.now = at(16, 12);
  send({ type: 'tick' });
  h.playbooks = playbooks(undefined, { ...OPS, 'ops:cleanup': { ...OPS['ops:cleanup'], description: 'Prune worktrees' } });
  send({ type: 'run-schedule', name: 'cleanup' });
  h.now = at(23, 12);
  send({ type: 'tick' });
  h.settings = settings({ schedules: { cleanup: { ...WEEKLY, at: 13 * 60, repoRoot: 'D:/git/app' } } });
  send({ type: 'tick' });
  h.settings = settings({ schedules: { cleanup: WEEKLY, review: BY_HAND } });
  send({ type: 'tick' });

  return { h, results };
}

describe("built-in sources' writes", () => {
  it('store the same tickets, work items, sessions, events and schedule state', async () => {
    const { h, results } = recordedRun();
    const histories: unknown[] = [];

    // A ticket a ticket report replaced leaves a gap in the IDs.
    for (let id = 1; id <= 20; id++) {
      const history = h.store.ticketHistory(id);

      // The log began when the store was created, at the real time.
      if (history !== null) histories.push({ ...history, recordedSince: null, revision: null });
    }

    const recorded = { results, histories, schedules: h.store.schedules.states() };

    await expect(`${JSON.stringify(recorded, null, 2)}\n`).toMatchFileSnapshot('./fixtures/built-in-sources-store.json');
  });
});
