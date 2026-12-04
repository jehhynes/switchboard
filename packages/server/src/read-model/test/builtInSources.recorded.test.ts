import type { FlowEvent, Playbook, Settings, Ticket, TicketHistory } from '@switchboard/core';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LINK_KINDS } from '../../test/linkKinds.js';

// The recorded times and their words are in the zone the fixture was recorded in, whatever the machine's. The zone is set before the modules
// load, because their time formatters take it when they are created.
const zone = process.env['TZ'];
process.env['TZ'] = 'America/New_York';

const { WORK_ACTIONS } = await import('../../test/workActions.js');
const { Store, handle, parsePlaybook, parseSettings, reportTools } = await import('@switchboard/core');
const { CLAUDE_INSTRUCTIONS, CLAUDE_SETTINGS, claudeLaunch, claudeStopTarget, claudeView } = await import('@switchboard/claude');
const { BUILT_IN_PROVIDERS } = await import('../../runtime.js');
const { historyView } = await import('../history.js');
const { listView } = await import('../listView.js');
const { buildSnapshot } = await import('../snapshot.js');
const { windowOf } = await import('../../access/workspaces.js');
const { inputs } = await import('./snapshotFixtures.js');
const { HISTORY_PROVIDERS } = await import('../../test/viewFixtures.js');

afterAll(() => {
  if (zone === undefined) {
    delete process.env['TZ'];
  } else {
    process.env['TZ'] = zone;
  }
});

// The tickets of Switchboard's built-in sources, prompts (the ad-hoc source) and schedules, as rows, History, VS Code workspace names and
// rendered prompts show them (PRD R6, R68, R81, R82, R83, R122, R126). Recorded before the built-in sources left `settings.sources`, so each
// reads the same after.

const T0 = new Date(2026, 9, 7, 9, 0, 0).getTime();
const MINUTE = 60_000;
const WINDOWS = 'C:/w';

const DAILY = { playbook: 'ops:cleanup', repoRoot: 'D:/git/app', every: 'day', at: '12:00' };
const BY_HAND = { playbook: 'ops:review', repoRoot: 'D:/git/app' };

/** Settings as settings.json holds them, with the ad-hoc repo root under `sources.adhoc` (PRD R3). */
function settingsOf(schedules: Record<string, unknown>): Settings {
  const file = {
    sessions: { concurrency: 2 },
    sources: { github: { pollIntervalSeconds: 300, repoRoot: 'D:/git/app', triagePlaybook: 'triage:github' }, adhoc: { repoRoot: 'D:/scratch' } },
    schedules,
  };
  const parsed = parseSettings(JSON.stringify(file), BUILT_IN_PROVIDERS);

  if ('errors' in parsed) {
    throw new Error(JSON.stringify(parsed.errors));
  }

  return parsed.settings;
}

function playbooks(): Map<string, Playbook> {
  const entries: Record<string, unknown> = {
    'triage:github': { description: 'Triage', kind: 'triage', template: 'Classify.' },
    'dev:fix': { description: 'Fix a bug', autoStart: false, template: 'Fix {{ticket.source}} {{ticket.ref}}: {{ticket.title}}.' },
    'ops:cleanup': { description: 'Remove finished worktrees', autoStart: true, workdir: 'repoRoot', reports: ['done'], template: '/cleanup-worktrees {{ticket.source}} {{ticket.sourceKey}} {{ticket.ref}}' },
    'ops:review': { description: 'Review the week', autoStart: true, workdir: 'repoRoot', reports: ['done'], template: '/review {{ticket.source}}' },
  };

  return new Map(Object.entries(entries).map(([name, entry]) => [name, (parsePlaybook(name, entry, BUILT_IN_PROVIDERS) as { playbook: Playbook }).playbook]));
}

const ISSUE = { sourceKey: '50', ref: '#50', repo: '', sourceId: null, title: 'Inbox badge', url: 'https://example.com/acme/app/issues/50', assigned: true, pool: false, sortAt: null, enteredAt: null };

/** Drives a real store through the flow with every kind of built-in source's ticket, two session slots. */
class Run {
  readonly store = Store.open(':memory:');
  now = T0;
  settings = settingsOf({ cleanup: DAILY, review: BY_HAND });
  #sessions = 0;

  send(event: FlowEvent): void {
    this.store.transaction(() =>
      handle(this.store, event, { now: this.now, settings: this.settings, playbooks: playbooks(), report: 'report', reports: reportTools(), newSessionId: () => `s${++this.#sessions}`, prepare: () => claudeLaunch(this.settings, () => 'uuid'), stopTarget: claudeStopTarget, view: claudeView, providerSettings: () => CLAUDE_SETTINGS, instructions: () => CLAUDE_INSTRUCTIONS }),
    );
    this.now += MINUTE;
  }
}

function recordedRun(): Run {
  const run = new Run();

  // A session's task report, whose parent is then deleted, so the ticket alone says it is a task (PRD R68, R120).
  run.send({ type: 'poll', source: 'github', tickets: [ISSUE] });
  run.send({ type: 'triage-succeeded', triageId: 1, context: 'ctx', playbook: 'dev:fix', immediacy: null, severity: null, model: null });
  run.send({ type: 'start', workItemId: 1 });
  run.send({ type: 'session-started', sessionId: 's1', nativeSessionId: 'native-1', shortId: 'aaa11111' });
  run.send({ type: 'report', sessionId: 's1', report: { kind: 'task', prompt: 'Fix the flaky test\nIn store.test.ts', repo: null, title: null } });
  run.send({ type: 'delete', workItemId: 1 });
  // A typed prompt that starts at once, moved by its session's ticket report onto a GitHub ticket with a playbook (PRD R6, R83); it holds the slot.
  run.send({ type: 'adhoc', prompt: 'Fix the badge\nIt counts twice.', repoRoot: 'D:/git/app', start: true });
  run.send({ type: 'session-started', sessionId: 's2', nativeSessionId: 'native-2', shortId: 'bbb22222' });
  run.send({ type: 'ticket', sessionId: 's2', source: 'github', sourceKey: '77', ref: '#77', repo: '', title: 'Inbox badge counts twice', url: 'https://example.com/acme/app/issues/77', playbook: 'dev:fix' });
  // Schedules (PRD R82): first seen, a run that comes due, starts and reports done, a time skipped while that run is open, Run now for each, the
  // second waiting for a free slot, a changed schedule and a removed one.
  run.send({ type: 'tick' });
  run.now = new Date(2026, 9, 7, 12, 0).getTime();
  run.send({ type: 'tick' });
  run.send({ type: 'session-started', sessionId: 's3', nativeSessionId: 'native-3', shortId: 'ccc33333' });
  run.now = new Date(2026, 9, 8, 12, 0).getTime();
  run.send({ type: 'tick' });
  run.send({ type: 'report', sessionId: 's3', report: { kind: 'done' } });
  run.send({ type: 'run-schedule', name: 'cleanup' });
  run.send({ type: 'session-started', sessionId: 's4', nativeSessionId: 'native-4', shortId: 'ddd44444' });
  run.send({ type: 'run-schedule', name: 'review' });
  // A registered session and a standalone one (PRD R81, R122).
  run.send({ type: 'register', provider: 'claude', nativeSessionId: 'native-r', shortId: 'rrr00000', cwd: 'D:/git/app', title: 'Prepare fix' });
  run.send({ type: 'new-session', repoRoot: 'D:/scratch', prompt: 'Explain the badge' });
  // Typed prompts that wait for Start, and that wait for a free slot (PRD R6).
  run.send({ type: 'adhoc', prompt: 'Tidy the docs', repoRoot: 'D:/scratch' });
  run.send({ type: 'adhoc', prompt: 'Update the changelog', repoRoot: 'D:/git/app', start: true });
  run.settings = settingsOf({ cleanup: { ...DAILY, at: '13:00' } });
  run.send({ type: 'tick' });

  return run;
}

/** The value with every backslash in its text turned into a forward slash. */
function forwardSlashes<T>(value: T): T {
  return JSON.parse(JSON.stringify(value).replaceAll('\\\\', '/')) as T;
}

describe("built-in sources' tickets", () => {
  beforeEach(() => {
    // History words times against the clock.
    vi.useFakeTimers({ toFake: ['Date'], now: new Date(2026, 9, 8, 14, 0).getTime() });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('read the same in rows, History, workspace names and rendered prompts', async () => {
    const run = recordedRun();
    const snapshot = buildSnapshot(
      run.store,
      { ...inputs(), settings: run.settings, playbooks: [...playbooks()], enabled: ['github'], sources: ['github'], kinds: { github: { label: 'GitHub' } }, now: run.now },
      BUILT_IN_PROVIDERS,
    );
    const list = listView(snapshot, run.now, WINDOWS, LINK_KINDS, WORK_ACTIONS);
    const tickets: Ticket[] = [];

    for (let id = 1; run.store.work.ticket(id) !== null; id++) {
      tickets.push(run.store.work.ticket(id)!);
    }

    const histories: unknown[] = [];

    for (const ticket of tickets) {
      const history = JSON.parse(JSON.stringify(run.store.ticketHistory(ticket.id))) as TicketHistory;

      // The log began when the store was created, at the real time.
      histories.push({ ...historyView(history, run.now, HISTORY_PROVIDERS), recordedSince: null });
    }

    const recorded = {
      tickets: tickets.map(({ id, source, sourceKey, ref, sourceId, adhocKey, repoRoot }) => ({ id, source, sourceKey, ref, sourceId, adhocKey, repoRoot })),
      repoRoots: snapshot.repoRoots,
      sourceStates: snapshot.sourceStates,
      rows: forwardSlashes(list.groups.flatMap((group) => group.rows)),
      windows: snapshot.workItems.map((item) => ({ workItemId: item.id, window: windowOf(item, WINDOWS)?.name ?? null })),
      prompts: snapshot.workItems.map((item) => ({ workItemId: item.id, taskPrompt: run.store.work.workItem(item.id)!.taskPrompt })),
      histories,
    };

    await expect(`${JSON.stringify(recorded, null, 2)}\n`).toMatchFileSnapshot('./fixtures/built-in-sources.json');
  });
});
