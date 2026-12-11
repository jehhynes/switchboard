import { describe, expect, it } from 'vitest';
import type { ScheduleSettings } from '../../../../domain/src/settings/settings.js';
import { AUTO_START_OFF } from '../../../../domain/src/transitions/triage.js';
import type { FlowAction } from '../flow.js';
import { only } from './flowFixtures.js';
import { Harness, issue, playbooks, settings } from './flowHarness.js';

// `sessions.autoStart` off: work that would queue without the operator waits in Not started; what the operator starts, and what is queued already, is unchanged.

const triageId = (action: FlowAction | undefined) => (action as Extract<FlowAction, { type: 'triage' }>).triageId;
const succeeded = (h: Harness, action: FlowAction | undefined) => h.act({ type: 'triage-succeeded', triageId: triageId(action), context: 'c', playbook: 'support:defect', immediacy: null, severity: null, model: null });
const turn = (h: Harness, autoStart: boolean) => {
  h.settings = { ...h.settings, sessions: { ...h.settings.sessions, autoStart } };
};

describe('auto-start off', () => {
  it('leaves the work item of a playbook that starts by itself unstarted after triage, with the reason, until the operator starts it', () => {
    const h = new Harness({ settings: settings({ sessions: { autoStart: false } }) });
    const [triage] = h.poll(issue('1'));

    expect(succeeded(h, triage)).toEqual([]);
    expect(h.item(1)).toMatchObject({ status: 'unstarted', playbook: 'support:defect', error: AUTO_START_OFF, queuedAt: null });

    expect(only(h.act({ type: 'start', workItemId: 1 }), 'start-session').workItemId).toBe(1);
    expect(h.item(1)).toMatchObject({ status: 'running', error: null });
  });

  it('does not queue what waited while it was off once it is on again', () => {
    const h = new Harness({ settings: settings({ sessions: { autoStart: false } }) });
    const [triage] = h.poll(issue('1'));

    succeeded(h, triage);
    turn(h, true);

    expect(h.act({ type: 'tick' })).toEqual([]);
    expect(h.item(1)).toMatchObject({ status: 'unstarted', error: AUTO_START_OFF });
  });

  it('keeps a work item queued before it was turned off queued, and starts it when a slot frees', () => {
    const h = new Harness({ settings: settings({ sessions: { concurrency: 1 } }) });
    const [first, second] = h.poll(issue('1'), issue('2'));
    const session = h.started(only(succeeded(h, first), 'start-session'));

    expect(succeeded(h, second)).toEqual([]);
    expect(h.item(2)).toMatchObject({ status: 'queued' });

    turn(h, false);
    const ended = [h.report(session, { kind: 'done' }), { actions: h.act({ type: 'roster', sessions: [] }) }].flatMap((result) => ('actions' in result ? result.actions : []));

    expect(ended.filter((action) => action.type === 'start-session').map((action) => (action as Extract<FlowAction, { type: 'start-session' }>).workItemId)).toEqual([2]);
  });

  it('queues an ad-hoc prompt the operator asked to start', () => {
    const h = new Harness({ settings: settings({ sessions: { autoStart: false } }) });

    expect(only(h.act({ type: 'adhoc', prompt: 'Write hello.txt', repoRoot: 'D:/scratch', start: true }), 'start-session').workItemId).toBe(1);
  });

  describe('schedules', () => {
    // Local times, as schedules run at their time where the operator is. Thursday 15 October 2026.
    const at = (day: number, hour: number, minute = 0) => new Date(2026, 9, day, hour, minute).getTime();
    const OPS = { 'ops:cleanup': { description: 'Remove finished worktrees', autoStart: true, reports: ['done'], template: '/cleanup-worktrees' } };
    const WEEKLY: ScheduleSettings = { playbook: 'ops:cleanup', repo: 'widgets', every: 'week', day: 'fri', at: 12 * 60 };
    const harness = () => {
      const h = new Harness({ settings: settings({ schedules: { cleanup: WEEKLY }, sessions: { autoStart: false } }), playbooks: playbooks(undefined, OPS) });

      h.now = at(15, 10);
      h.act({ type: 'tick' });
      return h;
    };
    const items = (h: Harness) => h.store.work.workItemsForTicket(h.store.work.findTicket('schedule', 'cleanup')!.id);

    it('leaves a due run of a playbook that starts by itself unstarted, with the reason', () => {
      const h = harness();

      h.now = at(16, 12);
      expect(h.act({ type: 'tick' })).toEqual([]);
      expect(items(h)).toMatchObject([{ playbook: 'ops:cleanup', status: 'unstarted', error: AUTO_START_OFF, queuedAt: null }]);
    });

    it('starts Run now, which the operator pressed', () => {
      const h = harness();

      expect(only(h.act({ type: 'run-schedule', name: 'cleanup' }), 'start-session')).toMatchObject({ kind: 'task', cwd: 'D:/git/widgets' });
      expect(items(h)).toMatchObject([{ status: 'running', error: null }]);
    });
  });
});
