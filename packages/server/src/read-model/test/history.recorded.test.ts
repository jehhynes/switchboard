import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { FlowEvent, HistoryFact, Playbook, Settings, TicketHistory } from '@switchboard/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BUILT_IN_KEY_LABELS } from '../../test/sourcePlugins.js';

import { MESSAGES, MIGRATIONS, Store, handle, parsePlaybook, providerValues, reportTools } from '@switchboard/core';
import { CLAUDE_INSTRUCTIONS, CLAUDE_SETTINGS, claudeLaunch, claudeStopTarget, claudeView, PERMISSION_PROMPT, START_PROMPT } from '@switchboard/claude';
import { BUILT_IN_PROVIDERS, DEFAULT_SETTINGS } from '../../test/providers.js';
import { historyView } from '../history.js';
import type { HistoryView } from '../history.js';
import { HISTORY_PROVIDERS } from '../../test/viewFixtures.js';
import { migrated } from '../../test/migrated.js';
import { moveByEarlierServer, queueByEarlierServer } from './snapshotFixtures.js';

const T0 = new Date(2026, 9, 7, 9, 0, 0).getTime();
const MINUTE = 60_000;

const SETTINGS: Settings = {
  ...DEFAULT_SETTINGS,
  triage: { ...DEFAULT_SETTINGS.triage, concurrency: 10 },
  sources: { github: { kind: 'github', pollIntervalSeconds: 300, repoRoot: 'D:/git/app', triagePlaybook: 'triage:github', setupPrompt: '', namespace: '', options: {} } },
};

function playbooks(): Map<string, Playbook> {
  const entries: Record<string, unknown> = {
    'triage:github': { description: 'Triage', kind: 'triage', template: 'Classify.' },
    'dev:question': { description: 'Answer a question', reports: ['approval', 'worktree'], template: 'Answer {{ticket.title}}.' },
    'dev:fix': { description: 'Fix a bug', autoStart: false, template: 'Fix {{ticket.title}}.' },
    'dev:handoff': { description: 'Hand off', reports: ['playbook'], template: 'Hand off {{ticket.title}}.' },
    'dev:close': { description: 'Close an issue', reports: ['done', 'approval'], template: 'Close {{ticket.title}}.' },
    'ops:cleanup': { description: 'Remove finished worktrees', autoStart: true, reports: ['done'], template: '/cleanup-worktrees' },
  };

  return new Map(Object.entries(entries).map(([name, entry]) => [name, (parsePlaybook(name, entry, BUILT_IN_PROVIDERS) as { playbook: Playbook }).playbook]));
}

const ISSUE = { sourceKey: '77', ref: '#77', repo: '', sourceId: null, title: 'Inbox badge', url: 'https://example.com/acme/app/issues/77', assigned: true, pool: false, sortAt: null, enteredAt: null as number | null };
const ticket = (key: string, fields: Partial<typeof ISSUE> = {}) => ({ ...ISSUE, sourceKey: key, ref: `#${key}`, title: `Issue ${key}`, url: `https://example.com/acme/app/issues/${key}`, ...fields });

/** Drives a real store through the flow, and returns every ticket's History as the server sends it. */
class Run {
  readonly store = migrated.open();
  now = T0;
  #sessions = 0;

  /** `questionReport`: the provider asks with the question report (PRD R70). */
  constructor(
    private readonly questionReport = false,
    public settings: Settings = SETTINGS,
  ) {}

  send(event: FlowEvent): void {
    this.store.transaction(() =>
      handle(this.store, event, { now: this.now, settings: this.settings, playbooks: playbooks(), report: 'report', reports: reportTools(), newSessionId: () => `s${++this.#sessions}`, prepare: () => claudeLaunch(providerValues(SETTINGS.sessions, CLAUDE_SETTINGS), () => 'uuid'), stopTarget: claudeStopTarget, view: claudeView, providerSettings: () => CLAUDE_SETTINGS, providerRefusal: () => null, interactiveRefusal: () => null, instructions: () => ({ ...CLAUDE_INSTRUCTIONS, questionReport: this.questionReport }) }),
    );
    this.now += MINUTE;
  }

  /** Logs the operator's event on ticket 1 with its fact and refusal, as an earlier server recorded a command no server takes now. */
  logged(type: string, workItemId: number, fact: HistoryFact, refused: string | null = null): void {
    this.store.transaction(() => {
      this.store.beginEvent({ at: this.now, type, actor: 'operator', ticketId: 1, workItemId, sessionId: null, triageId: null }, { logWithoutChanges: true });
      this.store.recordFact(fact);

      if (refused !== null) {
        this.store.refuseEvent(refused);
      }

      this.store.endEvent();
    });
    this.now += MINUTE;
  }

  views(): unknown[] {
    const views: unknown[] = [];

    for (let id = 1; this.store.ticketHistory(id) !== null; id++) {
      const history = JSON.parse(JSON.stringify(this.store.ticketHistory(id))) as TicketHistory;

      views.push(historyView(history, this.now, HISTORY_PROVIDERS, BUILT_IN_KEY_LABELS));
    }

    return views;
  }
}

/** Ticket 77: triage, notes, the session's reports, and Ready for review's moves an earlier server recorded (PRD R73). */
function workRun(): Run {
  const run = new Run();

  run.send({ type: 'poll', source: 'github', tickets: [ISSUE] });
  run.send({ type: 'triage-succeeded', triageId: 1, context: 'ctx', playbook: 'dev:question', immediacy: 'URGENT', severity: 'HIGH', model: 'claude-sonnet-5' });
  run.send({ type: 'snooze', ticketId: 1, until: run.now + 5 * MINUTE });
  run.send({ type: 'snooze', ticketId: 1, until: run.now - MINUTE });
  run.send({ type: 'restore', ticketId: 1 });
  run.send({ type: 'snooze', ticketId: 1, until: null });
  run.send({ type: 'restore', ticketId: 1 });
  run.send({ type: 'restore', ticketId: 99 });
  run.send({ type: 'comment', workItemId: 1, text: '  Waiting on Ada.\nAsk again Monday.\n' });
  run.send({ type: 'comment', workItemId: 1, text: ' ' });
  run.send({ type: 'start', workItemId: 1 });
  run.send({ type: 'session-started', sessionId: 's1', nativeSessionId: 'native-1', shortId: 'abc12345' });
  run.send({ type: 'report', sessionId: 's1', report: { kind: 'stage', stage: '  researching  ' } });
  run.send({ type: 'report', sessionId: 's1', report: { kind: 'worktree', path: 'D:/git/app.worktrees/badge', branch: 'badge' } });
  run.send({ type: 'report', sessionId: 's1', report: { kind: 'link', label: 'PR 12', target: 'https://example.com/acme/app/pull/12' } });
  run.send({ type: 'report', sessionId: 's1', report: { kind: 'approval', prompt: '/publish', summary: 'Post the answer', report: 'D:/drafts/reply-2.md' } });
  run.logged('move', 1, { type: 'moved' });
  run.logged('move', 1, { type: 'moved' }, 'A work item cannot move after itself.');
  run.logged('reset-position', 1, { type: 'position-reset' });
  run.now += MINUTE;
  run.send({ type: 'mark-done', workItemId: 1 });
  // A report after the work item is done stores no state.
  run.send({ type: 'report', sessionId: 's1', report: { kind: 'stage', stage: 'late' } });

  return run;
}

/** A session's playbook handoff, an earlier server's follow-ups and the question, with refusals and repeats (PRD R23, R68, R70). */
function handoffRun(): Run {
  const run = new Run(true);

  run.send({ type: 'poll', source: 'github', tickets: [ISSUE] });
  run.send({ type: 'triage-succeeded', triageId: 1, context: 'ctx', playbook: 'dev:handoff', immediacy: null, severity: null, model: null });
  run.send({ type: 'start', workItemId: 1 });
  run.send({ type: 'session-started', sessionId: 's1', nativeSessionId: 'native-1', shortId: 'abc12345' });
  run.send({ type: 'report', sessionId: 's1', report: { kind: 'playbook', playbook: 'triage:github' } });
  run.send({ type: 'report', sessionId: 's1', report: { kind: 'playbook', playbook: 'dev:fix' } });
  // Task reports an earlier server took (PRD R68, withdrawn): a follow-up, its repeat, a refused repo and a second follow-up.
  queueByEarlierServer(run.store, run.now, 's1', { repo: null, title: null }, { followUp: { prompt: 'Fix the flaky test\nIn store.test.ts', title: 'Fix the flaky test', repoRoot: 'D:/git/app' } });
  run.now += MINUTE;
  queueByEarlierServer(run.store, run.now, 's1', { repo: null, title: null }, { repeat: true });
  run.now += MINUTE;
  queueByEarlierServer(run.store, run.now, 's1', { repo: 'D:/elsewhere', title: 'Docs' }, { refused: 'D:/elsewhere is not a configured repo root. Repo roots: D:/git/app.' });
  run.now += MINUTE;
  queueByEarlierServer(run.store, run.now, 's1', { repo: 'd:\\git\\app', title: '  Docs  ' }, { followUp: { prompt: 'Tidy the docs', title: 'Docs', repoRoot: 'D:/git/app' } });
  run.now += MINUTE;
  run.send({ type: 'report', sessionId: 's1', report: { kind: 'question', text: 'Which branch?' } });

  return run;
}

/** An approval pending through a resumed turn and a stop, then approved, and one kept through Mark done and Reopen (PRD R23, R34, R86). */
function approvalRun(): Run {
  const run = new Run();
  const approval = { kind: 'approval' as const, prompt: '/publish', summary: 'Post the answer', report: 'D:/drafts/reply.md' };

  run.send({ type: 'poll', source: 'github', tickets: [ticket('1'), ticket('2')] });
  run.send({ type: 'triage-succeeded', triageId: 1, context: 'ctx', playbook: 'dev:question', immediacy: null, severity: null, model: null });
  run.send({ type: 'triage-succeeded', triageId: 2, context: 'ctx', playbook: 'dev:question', immediacy: null, severity: null, model: null });
  run.send({ type: 'start', workItemId: 1 });
  run.send({ type: 'session-started', sessionId: 's1', nativeSessionId: 'native-1', shortId: 'abc12345' });
  run.send({ type: 'report', sessionId: 's1', report: approval });
  run.send({ type: 'state-observed', sessionId: 's1', state: 'idle', detail: null });
  run.send({ type: 'approve', workItemId: 99 });
  run.send({ type: 'state-observed', sessionId: 's1', state: 'running', detail: null });
  run.send({ type: 'approve', workItemId: 1 });
  run.send({ type: 'state-observed', sessionId: 's1', state: 'idle', detail: null });
  run.send({ type: 'state-observed', sessionId: 's1', state: 'running', detail: null });
  run.send({ type: 'stop', workItemId: 1 });
  run.send({ type: 'stop-succeeded', sessionId: 's1', reason: 'operator' });
  run.send({ type: 'approve', workItemId: 1 });
  run.send({ type: 'session-started', sessionId: 's2', nativeSessionId: 'native-2', shortId: 'def67890' });
  run.send({ type: 'report', sessionId: 's2', report: { kind: 'done' } });
  run.send({ type: 'start', workItemId: 2 });
  run.send({ type: 'session-started', sessionId: 's3', nativeSessionId: 'native-3', shortId: 'aaa11111' });
  run.send({ type: 'report', sessionId: 's3', report: { ...approval, summary: null, report: null } });
  run.send({ type: 'state-observed', sessionId: 's3', state: 'idle', detail: null });
  run.send({ type: 'mark-done', workItemId: 2 });
  run.send({ type: 'reopen', workItemId: 2 });

  return run;
}

/** The session's pending done check, as the server reads it to schedule the second read (PRD R10). */
const pendingCheck = (run: Run, sessionId: string) => run.store.sessions.doneCheck(sessionId)!.attempt;
/** A done check the server scheduled for an earlier report. */
const STALE_CHECK = 0;

/**
 * Done reports whose ticket a fresh read still lists (PRD R10): one the second read blocks after a stale read changed nothing, one an
 * approval replaces, and one the second read settles as done.
 */
function doneCheckRun(): Run {
  const run = new Run();

  run.send({ type: 'poll', source: 'github', tickets: [ticket('1'), ticket('2'), ticket('3')] });

  for (const triageId of [1, 2, 3]) {
    run.send({ type: 'triage-succeeded', triageId, context: 'ctx', playbook: 'dev:close', immediacy: null, severity: null, model: null });
  }

  run.send({ type: 'start', workItemId: 1 });
  run.send({ type: 'session-started', sessionId: 's1', nativeSessionId: 'native-1', shortId: 'abc12345' });
  run.send({ type: 'report', sessionId: 's1', report: { kind: 'done', assigned: true } });
  run.send({ type: 'done-checked', sessionId: 's1', attempt: STALE_CHECK, assigned: false });
  run.send({ type: 'done-checked', sessionId: 's1', attempt: pendingCheck(run, 's1'), assigned: true });
  run.send({ type: 'start', workItemId: 2 });
  run.send({ type: 'session-started', sessionId: 's2', nativeSessionId: 'native-2', shortId: 'def67890' });
  run.send({ type: 'report', sessionId: 's2', report: { kind: 'done', assigned: true } });
  const replaced = pendingCheck(run, 's2');
  run.send({ type: 'report', sessionId: 's2', report: { kind: 'approval', prompt: '/publish', summary: 'Close the issue', report: null } });
  run.send({ type: 'done-checked', sessionId: 's2', attempt: replaced, assigned: false });
  run.send({ type: 'start', workItemId: 3 });
  run.send({ type: 'session-started', sessionId: 's3', nativeSessionId: 'native-3', shortId: 'aaa11111' });
  run.send({ type: 'report', sessionId: 's3', report: { kind: 'done', assigned: true } });
  run.send({ type: 'done-checked', sessionId: 's3', attempt: pendingCheck(run, 's3'), assigned: false });

  return run;
}

/** Triage results, failures and cancellations for work items. */
function triageRun(): Run {
  const run = new Run();

  run.send({ type: 'poll', source: 'github', tickets: [ticket('1'), ticket('2'), ticket('3'), ticket('4')] });
  // Triage 1 chose an unknown playbook, 2 failed, 3 was cancelled, 4 chose a playbook that waits for Start, with nothing new.
  run.send({ type: 'triage-succeeded', triageId: 1, context: 'ctx', playbook: 'dev:gone', immediacy: null, severity: null, model: null });
  run.send({ type: 'triage-failed', triageId: 2, error: 'Timed out\nafter 60s.', context: null });
  run.send({ type: 'triage-cancelled', triageId: 3 });
  run.send({ type: 'triage-succeeded', triageId: 4, context: 'ctx', playbook: 'dev:fix', immediacy: 'NON-BLOCKING', severity: null, model: 'claude-haiku-5', stale: true });
  // Late results for ended attempts change nothing.
  run.send({ type: 'triage-succeeded', triageId: 2, context: 'ctx', playbook: 'dev:fix', immediacy: null, severity: null, model: null });
  run.send({ type: 'triage-failed', triageId: 4, error: 'Late.', context: null });

  return run;
}

/** Pool tickets: triage, a pick with a choice and guidance, a failed triage tried again, and a cancelled one. */
function poolRun(): Run {
  const run = new Run();
  const pool = (key: string) => ticket(key, { assigned: false, pool: true, enteredAt: T0 });

  run.send({ type: 'poll', source: 'github', tickets: [pool('10'), pool('11'), pool('12'), pool('13')] });
  run.send({ type: 'pick', ticketId: 1, playbook: 'dev:fix' });
  run.send({ type: 'retriage-pool', ticketId: 1 });
  run.send({ type: 'triage-succeeded', triageId: 1, context: 'ctx', playbook: 'dev:question', immediacy: null, severity: null, model: null });
  run.send({ type: 'pick', ticketId: 1, playbook: 'dev:fix', guidance: '  Start with the inbox.  ' });
  run.send({ type: 'pick', ticketId: 1 });
  run.send({ type: 'triage-cancelled', triageId: 3 });
  run.send({ type: 'triage-failed', triageId: 2, error: 'No answer.', context: null });
  run.send({ type: 'retriage-pool', ticketId: 2 });
  run.send({ type: 'poll', source: 'github', tickets: [pool('10'), pool('11'), pool('12'), pool('13')] });
  run.send({ type: 'triage-succeeded', triageId: run.store.work.poolTriages(2).at(-1)!.id, context: 'ctx', playbook: 'dev:fix', immediacy: null, severity: 'LOW', model: null });
  run.send({ type: 'pick', ticketId: 2 });
  run.send({ type: 'poll', source: 'github', tickets: [pool('11'), pool('12')] });
  // Ticket 13 left the pool while its triage ran, so the result discards it.
  run.send({ type: 'triage-succeeded', triageId: 4, context: 'ctx', playbook: 'dev:fix', immediacy: null, severity: null, model: null });

  return run;
}

/** A claim the poll releases, once unassigned and once assigned again (PRD R85). */
function claimRun(): Run {
  const run = new Run();

  run.send({ type: 'new-session', repoRoot: 'D:/git/app', prompt: 'Prepare fix' });
  run.store.work.updateWorkItem(1, { playbook: 'dev:fix' });
  run.send({ type: 'session-started', sessionId: 's1', nativeSessionId: 'native', shortId: 'native' });
  run.send({ type: 'claim', sessionId: 's1', source: 'github', sourceKey: '77', ref: '#77', repo: '', title: 'Fix', url: ISSUE.url, key: 'I:A', release: false, assigned: false });
  run.send({ type: 'claim', sessionId: 's1', source: 'github', sourceKey: '78', ref: '#78', repo: '', title: 'Other', url: ticket('78').url, key: 'I:B', release: false, assigned: false });
  run.send({ type: 'poll', source: 'github', tickets: [], assignments: [{ ticketId: 2, expectedKey: 'I:A', key: null }, { ticketId: 3, expectedKey: 'I:B', key: 'I:C' }] });

  return run;
}

/** Starts a session its provider holds in the terminal holder, as its launch chose (PRD R93). */
function startHeld(run: Run, sessionId: string, shortId: string): void {
  run.send({ type: 'session-started', sessionId, nativeSessionId: `${sessionId}-native`, shortId, launchId: 'launch-1' });
}

const USAGE = { kind: 'usage' as const, window: 'five_hour', resetsAt: T0 + 3 * 60 * MINUTE, exact: true, cli: true, message: 'You have hit your limit' };

/**
 * Operator commands and a held session's observations: Start with a playbook, guidance or an edited prompt, prompts and limits, a release
 * and a resume, a fork, stops that fail and succeed, Retry and Delete (PRD R34, R41, R77, R78, R93, R95, R111, R120).
 */
function sessionRun(): Run {
  const run = new Run();

  run.send({ type: 'poll', source: 'github', tickets: [ticket('1'), ticket('2'), ticket('3'), ticket('4')] });

  for (const triageId of [1, 2, 3, 4]) {
    run.send({ type: 'triage-succeeded', triageId, context: 'ctx', playbook: 'dev:fix', immediacy: null, severity: null, model: null });
  }

  run.send({ type: 'start', workItemId: 1, playbook: 'dev:question', guidance: '  Look at the badge first.  ' });
  startHeld(run, 's1', 'abc12345');
  run.send({ type: 'state-observed', sessionId: 's1', state: 'waiting', detail: PERMISSION_PROMPT });
  run.send({ type: 'state-observed', sessionId: 's1', state: 'running', detail: null });
  run.send({ type: 'state-observed', sessionId: 's1', state: 'failed', detail: 'rate_limit', limit: USAGE });
  run.now = USAGE.resetsAt + 5 * MINUTE;
  run.send({ type: 'limit-attempt', sessionId: 's1', error: null });
  run.send({ type: 'limit-attempt', sessionId: 's1', error: 'The terminal is gone.' });
  run.send({ type: 'limit-skipped', sessionId: 's1', reason: 'input' });
  run.send({ type: 'state-observed', sessionId: 's1', state: 'running', detail: null });
  run.send({ type: 'state-observed', sessionId: 's1', state: 'failed', detail: 'rate_limit' });
  run.send({ type: 'state-observed', sessionId: 's1', state: 'running', detail: null });
  run.send({ type: 'state-observed', sessionId: 's1', state: 'idle', detail: null });
  run.send({ type: 'limit-found', sessionId: 's1', limit: USAGE });
  run.send({ type: 'roster', checked: ['s1'], sessions: [{ sessionId: 's1', state: 'idle', detail: null }], identities: [{ sessionId: 's1', nativeSessionId: 'fork-native', shortId: 'fff00000', state: 'idle', detail: null }] });
  run.send({ type: 'idle-release', sessionId: 's1' });
  run.send({ type: 'stop-failed', sessionId: 's1', reason: 'release', message: 'The terminal holder did not answer.', shortId: 'fff00000' });
  run.send({ type: 'idle-release', sessionId: 's1' });
  run.send({ type: 'stop-succeeded', sessionId: 's1', reason: 'release', shortId: 'fff00000' });
  run.send({ type: 'resuming', sessionId: 's1', launchId: 'launch-2' });
  run.send({ type: 'resumed', sessionId: 's1', launchId: 'launch-2' });

  run.send({ type: 'start', workItemId: 2 });
  run.send({ type: 'session-start-failed', sessionId: 's2', message: 'Claude Code did not start.' });
  run.send({ type: 'retry', workItemId: 2 });
  run.send({ type: 'retry', workItemId: 2 });
  run.send({ type: 'session-started', sessionId: 's3', nativeSessionId: 'native-3', shortId: 'ccc33333' });
  run.send({ type: 'state-observed', sessionId: 's3', state: 'waiting', detail: START_PROMPT });
  run.send({ type: 'stop', workItemId: 2 });
  run.send({ type: 'stop-failed', sessionId: 's3', reason: 'operator', message: 'Access is denied.' });
  run.send({ type: 'stop', workItemId: 2 });
  run.send({ type: 'stop-succeeded', sessionId: 's3', reason: 'operator' });
  run.send({ type: 'reopen', workItemId: 2 });

  run.send({ type: 'start', workItemId: 3 });
  run.send({ type: 'delete', workItemId: 3 });
  run.send({ type: 'delete', workItemId: 3 });
  run.send({ type: 'mark-done', workItemId: 4 });
  run.send({ type: 'start', workItemId: 4 });

  return run;
}

/** Ad-hoc work an earlier server moved to a ticket, a standalone session, a found worktree, and a poll's ticket changes (PRD R6, R83, R90, R122). */
function adhocRun(): Run {
  const run = new Run();

  run.send({ type: 'adhoc', prompt: 'Fix the badge\nIt counts twice.', repoRoot: 'D:/git/app', start: true });
  run.send({ type: 'session-started', sessionId: 's1', nativeSessionId: 'native-1', shortId: 'abc12345' });
  moveByEarlierServer(run.store, run.now, 's1', { source: 'github', sourceKey: '77', ref: '#77', repo: '', title: 'Inbox badge', url: ISSUE.url, playbook: 'dev:fix' });
  run.send({ type: 'worktree-found', source: 'github', sourceKey: '77', path: 'D:/git/app.worktrees/badge', branch: 'badge' });
  run.send({ type: 'poll', source: 'github', tickets: [{ ...ISSUE, title: 'Inbox badge counts twice', blockers: [{ ref: '#5', url: ticket('5').url, title: 'Counter' }] }] });
  run.send({ type: 'poll', source: 'github', tickets: [{ ...ISSUE, title: 'Inbox badge counts twice' }] });
  run.send({ type: 'snooze', ticketId: 1, until: run.now + 2 * MINUTE });
  run.send({ type: 'poll', source: 'github', tickets: [{ ...ISSUE, title: 'Inbox badge counts twice' }] });
  run.send({ type: 'poll', source: 'github', tickets: [{ ...ISSUE, title: 'Inbox badge counts twice' }] });
  run.send({ type: 'poll', source: 'github', tickets: [] });
  run.send({ type: 'new-session', repoRoot: 'D:/git/app', prompt: 'Prepare fix' });
  run.store.work.updateWorkItem(2, { playbook: 'dev:fix' });
  run.send({ type: 'session-started', sessionId: 's2', nativeSessionId: 'native-r', shortId: 'rrr00000' });
  run.send({ type: 'claim', sessionId: 's2', source: 'github', sourceKey: '79', ref: '#79', repo: '', title: 'Other', url: ticket('79').url, key: 'I:A', release: false, assigned: false });
  run.send({ type: 'claim', sessionId: 's2', source: 'github', sourceKey: '79', ref: '#79', repo: '', title: 'Other', url: ticket('79').url, key: 'I:A', release: true, assigned: false });
  run.send({ type: 'adhoc', prompt: 'Tidy the docs', repoRoot: 'D:/git/app' });
  run.send({ type: 'start', workItemId: 3, prompt: '  Tidy the docs and the README.  ' });

  return run;
}

// Local times, because schedules run at their time where the operator is.
const WEEKLY = { playbook: 'ops:cleanup', repoRoot: 'D:/git/app', every: 'week' as const, day: 'fri' as const, at: 12 * 60 };

/** A schedule's runs: due, skipped while one is open, run now, changed and removed (PRD R82). */
function scheduleRun(): Run {
  const run = new Run(false, { ...SETTINGS, schedules: { cleanup: WEEKLY } });

  run.now = new Date(2026, 9, 15, 10).getTime();
  run.send({ type: 'tick' });
  run.now = new Date(2026, 9, 16, 12).getTime();
  run.send({ type: 'tick' });
  run.send({ type: 'session-started', sessionId: 's1', nativeSessionId: 'native-1', shortId: 'abc12345' });
  run.now = new Date(2026, 9, 23, 12).getTime();
  run.send({ type: 'tick' });
  run.send({ type: 'report', sessionId: 's1', report: { kind: 'done' } });
  run.send({ type: 'run-schedule', name: 'cleanup' });
  run.send({ type: 'run-schedule', name: 'missing' });
  run.settings = { ...SETTINGS, schedules: { cleanup: { ...WEEKLY, at: 13 * 60 } } };
  run.send({ type: 'tick' });
  run.settings = SETTINGS;
  run.send({ type: 'tick' });

  return run;
}

/**
 * Markers and roster reads across two tickets: a question, its detail changing alone, a limit a marker and a roster read carry, a session the
 * roster no longer lists, and a marker for an ended session; a start that waits, a held session the holder lost, and the server's other
 * observations (PRD R41, R70, R94, R95, R111).
 */
function observationRun(): Run {
  const run = new Run();

  run.send({ type: 'poll', source: 'github', tickets: [ticket('1'), ticket('2'), ticket('3')] });

  for (const triageId of [1, 2, 3]) {
    run.send({ type: 'triage-succeeded', triageId, context: 'ctx', playbook: 'dev:fix', immediacy: null, severity: null, model: null });
  }

  run.send({ type: 'start', workItemId: 1 });
  run.send({ type: 'session-started', sessionId: 's1', nativeSessionId: 'native-1', shortId: 'abc12345' });
  run.send({ type: 'state-observed', sessionId: 's1', state: 'waiting', detail: 'Which branch?' });
  run.send({ type: 'state-observed', sessionId: 's1', state: 'waiting', detail: 'Which file?' });
  // Two details the log clips to the same text.
  run.send({ type: 'state-observed', sessionId: 's1', state: 'waiting', detail: `${'Which file? '.repeat(200)}A` });
  run.send({ type: 'state-observed', sessionId: 's1', state: 'waiting', detail: `${'Which file? '.repeat(200)}B` });
  run.send({ type: 'state-observed', sessionId: 's1', state: 'running', detail: null });
  run.send({ type: 'state-observed', sessionId: 's1', state: 'idle', detail: null, limit: { ...USAGE, cli: false } });
  run.send({ type: 'state-observed', sessionId: 's1', state: 'running', detail: null });
  run.send({ type: 'start', workItemId: 2 });
  run.send({ type: 'session-start-pending', sessionId: 's2', message: 'Waiting for the terminal.' });
  run.send({ type: 'session-started', sessionId: 's2', nativeSessionId: 'native-2', shortId: 'def67890' });
  run.send({ type: 'roster', sessions: [{ sessionId: 's1', state: 'failed', detail: 'rate_limit', limit: USAGE }, { sessionId: 's2', state: 'waiting', detail: PERMISSION_PROMPT }] });
  run.send({ type: 'roster', sessions: [{ sessionId: 's2', state: 'running', detail: null }] });
  run.send({ type: 'state-observed', sessionId: 's1', state: 'running', detail: null });
  run.send({ type: 'release-cancelled', sessionId: 's2' });
  run.send({ type: 'start', workItemId: 3 });
  startHeld(run, 's3', 'ccc33333');
  run.send({ type: 'state-observed', sessionId: 's3', state: 'idle', detail: null });
  run.send({ type: 'idle-release', sessionId: 's3' });
  run.send({ type: 'resuming', sessionId: 's3', launchId: 'launch-2' });
  run.send({ type: 'resumed', sessionId: 's3', launchId: 'launch-2' });
  run.send({ type: 'session-ended', sessionId: 's3', cause: MESSAGES.holderStopped });
  run.send({ type: 'poll-failed', source: 'github', error: 'Bad credentials' });

  return run;
}

/** A claim whose reporting work item ends, a release refused, a worktree found twice, and conversations (PRD R85, R122). */
function claimReleaseRun(): Run {
  const run = new Run(false, { ...SETTINGS, sessions: { ...SETTINGS.sessions, installHooks: true } });

  run.send({ type: 'new-session', repoRoot: 'D:/git/app', prompt: 'Prepare fix' });
  run.store.work.updateWorkItem(1, { playbook: 'dev:fix' });
  run.send({ type: 'session-started', sessionId: 's1', nativeSessionId: 'native', shortId: 'native' });
  run.send({ type: 'claim', sessionId: 's1', source: 'github', sourceKey: '77', ref: '#77', repo: '', title: 'Fix', url: ISSUE.url, key: 'I:A', release: false, assigned: true });
  run.send({ type: 'claim', sessionId: 's1', source: 'github', sourceKey: '77', ref: '#77', repo: '', title: 'Fix', url: ISSUE.url, key: 'I:B', release: true, assigned: true });
  run.send({ type: 'worktree-found', source: 'github', sourceKey: '77', path: 'D:/git/app.worktrees/fix', branch: 'fix' });
  run.send({ type: 'worktree-found', source: 'github', sourceKey: '77', path: 'D:/git/app.worktrees/other', branch: 'other' });
  run.send({ type: 'mark-done', workItemId: 1 });
  run.send({ type: 'new-session', repoRoot: 'D:/git/app', prompt: 'Explain the badge' });
  run.send({ type: 'conversation-title', workItemId: 3, text: 'Badge counts', origin: 'provider-auto' });
  run.send({ type: 'item-session', workItemId: 3, prompt: 'And the inbox?' });

  return run;
}

/** A change row an earlier server logged for an event, before it recorded each change. */
interface LoggedRow {
  entity: string;
  entityId: string;
  op: string;
  workItemId: number | null;
  sessionId: string | null;
  fields: Record<string, [unknown, unknown]>;
}

/** A History an earlier server returned: each event with its detail and its logged rows. */
type RecordedHistory = Omit<TicketHistory, 'ticket' | 'events'> & {
  ticket: Omit<TicketHistory['ticket'], 'claimKey'> & { handledAssignmentKey: string | null };
  events: (Omit<TicketHistory['events'][number], 'fact'> & { detail: Record<string, unknown> | null; logged: LoggedRow[] })[];
};

/** The session columns the store keeps as comma-separated text; it keeps other lists and objects as JSON. */
const COMMA_LISTS = new Set(['reports', 'retiredIds']);

/** Inserts a recorded row's fields that `table` has columns for, each as the store writes it: a flag as 0 or 1, a comma list as text, other objects as JSON. */
function insertStored(db: DatabaseSync, table: string, row: object): void {
  const columns = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map((column) => String(column['name'])));
  const entries = Object.entries(row).filter(([name]) => columns.has(name));
  const stored = (name: string, value: unknown) =>
    typeof value === 'boolean' ? Number(value) : COMMA_LISTS.has(name) && Array.isArray(value) ? value.join(',') : typeof value === 'object' && value !== null ? JSON.stringify(value) : (value as string | number | null);
  db.prepare(`INSERT INTO ${table} (${entries.map(([name]) => name).join(', ')}) VALUES (${entries.map(() => '?').join(', ')})`).run(...entries.map(([name, value]) => stored(name, value)));
}

/** Replay the recorded ticket keys, work items, sessions and activity log through the store upgrade before rendering the historical view. */
function upgradedViews(histories: RecordedHistory[], now: number): HistoryView[] {
  const dir = mkdtempSync(join(tmpdir(), 'switchboard-history-'));
  try {
    const path = join(dir, 'history.db');
    const db = new DatabaseSync(path);
    try {
      const version = MIGRATIONS.findIndex((migration) => migration.includes('CREATE TABLE claims ('));
      db.exec(`PRAGMA foreign_keys = OFF; BEGIN; ${MIGRATIONS.slice(0, version).join(';')}; PRAGMA user_version = ${version};`);
      const ticket = db.prepare('INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot, handledAssignmentKey) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
      const event = db.prepare('INSERT OR IGNORE INTO events (id, at, type, actor, ticketId, workItemId, sessionId, detail, refused) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
      const change = db.prepare('INSERT INTO changes (eventId, ticketId, workItemId, sessionId, entity, entityId, op, fields) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
      for (const history of histories) {
        const t = history.ticket;
        ticket.run(t.id, t.source, t.sourceKey, t.title, t.url, Number(t.assigned), t.repoRoot, t.handledAssignmentKey);
        // Its work items and sessions as that server stored them, so the upgrade fills what later servers keep elsewhere, such as provider records.
        for (const item of history.workItems) {
          insertStored(db, 'workItems', item);
          for (const session of item.sessions) insertStored(db, 'sessions', session);
        }
        for (const e of history.events) {
          event.run(e.id, e.at, e.type, e.actor, e.ticketId, e.workItemId, e.sessionId, e.detail === null ? null : JSON.stringify(e.detail), e.refused);
          for (const c of e.logged) change.run(e.id, t.id, c.workItemId, c.sessionId, c.entity, c.entityId, c.op, JSON.stringify(c.fields));
        }
      }
      db.exec('COMMIT');
    } finally {
      db.close();
    }
    const store = Store.open(path);
    try {
      return histories.map((history) => {
        const { handledAssignmentKey: _, ...ticket } = history.ticket;
        const upgraded = store.ticketHistory(ticket.id)!;
        const sessions = new Map(upgraded.workItems.map((item) => [item.id, item.sessions]));
        const workItems = history.workItems.map((item) => ({ ...item, sessions: sessions.get(item.id)! }));
        return historyView({ ...history, workItems, ticket: { ...ticket, claimKey: upgraded.ticket.claimKey ?? null }, events: upgraded.events }, now, HISTORY_PROVIDERS, BUILT_IN_KEY_LABELS);
      });
    } finally {
      store.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('History of recorded runs', () => {
  beforeEach(() => {
    // History words times against the clock.
    vi.useFakeTimers({ toFake: ['Date'], now: T0 + 60 * MINUTE });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('reads the same for notes, triage, the pool, reports, approvals, done checks and claims', async () => {
    const views = { work: workRun().views(), approval: approvalRun().views(), handoff: handoffRun().views(), triage: triageRun().views(), pool: poolRun().views(), claim: claimRun().views(), doneCheck: doneCheckRun().views() };

    await expect(`${JSON.stringify(views, null, 2)}\n`).toMatchFileSnapshot('./fixtures/history-runs.json');
  });

  it('reads the same for operator commands, session observations, limits, ad-hoc moves, worktrees, polls and schedules', async () => {
    const views = { session: sessionRun().views(), adhoc: adhocRun().views(), schedule: scheduleRun().views() };

    await expect(`${JSON.stringify(views, null, 2)}\n`).toMatchFileSnapshot('./fixtures/history-commands.json');
  });

  it('reads the same for session observations, claims that end, and the server\'s other events', async () => {
    const views = { observation: observationRun().views(), claimRelease: claimReleaseRun().views() };

    await expect(`${JSON.stringify(views, null, 2)}\n`).toMatchFileSnapshot('./fixtures/history-observations.json');
  });

  it('renders recorded History from before facts after upgrading the database', async () => {
    // Each run's History as a server before facts and recorded changes logged it: no facts, a poll's claim releases in its detail,
    // and each row it wrote as a logged change. Those servers also registered sessions and ended, at their start, the sessions they no longer ran,
    // which the runs above no longer do, so these views are kept apart from theirs.
    const logged = JSON.parse(readFileSync(new URL('./fixtures/history-logged.json', import.meta.url), 'utf8')) as { nows: Record<string, number>; runs: Record<string, RecordedHistory[]> };
    const views = (run: string) => upgradedViews(logged.runs[run]!, logged.nows[run]!);
    const runs = { work: views('work'), approval: views('approval'), handoff: views('handoff'), triage: views('triage'), pool: views('pool'), claim: views('handled'), doneCheck: views('doneCheck') };
    const commands = { session: views('session'), adhoc: views('adhoc'), schedule: views('schedule') };
    const observations = { observation: views('observation'), claimRelease: views('handledEnd') };

    await expect(`${JSON.stringify(runs, null, 2)}\n`).toMatchFileSnapshot('./fixtures/history-logged-runs.json');
    await expect(`${JSON.stringify(commands, null, 2)}\n`).toMatchFileSnapshot('./fixtures/history-logged-commands.json');
    await expect(`${JSON.stringify(observations, null, 2)}\n`).toMatchFileSnapshot('./fixtures/history-logged-observations.json');
  });

  it('stores a fact with every event, so none is worded from its type and detail', () => {
    const runs = [workRun(), approvalRun(), handoffRun(), triageRun(), poolRun(), claimRun(), doneCheckRun(), sessionRun(), adhocRun(), scheduleRun(), observationRun(), claimReleaseRun()];
    const facts = (run: Run) => {
      const found: string[] = [];

      for (let id = 1; run.store.ticketHistory(id) !== null; id++) {
        found.push(...run.store.ticketHistory(id)!.events.map((event) => `${event.type}: ${event.fact?.type ?? '-'}${event.refused === null ? '' : ' (refused)'}`));
      }

      return found;
    };

    expect(runs.flatMap(facts).filter((fact) => fact.includes(': -'))).toEqual([]);

    // The events whose changes are their whole record: New session, a provider's title, and New session in this work item… and its refusal.
    const run = new Run(false, { ...SETTINGS, sessions: { ...SETTINGS.sessions, installHooks: true } });

    run.send({ type: 'new-session', repoRoot: 'D:/git/app', prompt: 'Explain the badge' });
    run.send({ type: 'session-started', sessionId: 's1', nativeSessionId: 'native-1', shortId: 'abc12345' });
    run.send({ type: 'state-observed', sessionId: 's1', state: 'idle', detail: null });
    run.send({ type: 'conversation-title', workItemId: 1, text: 'Badge counts', origin: 'provider-auto' });
    run.send({ type: 'item-session', workItemId: 1, prompt: 'And the inbox?' });
    run.send({ type: 'item-session', workItemId: 1, prompt: 'Again?' });
    // A resume's launch, and a release asked or cancelled, change nothing History shows, so they store no event.
    run.send({ type: 'resuming', sessionId: 's2', launchId: 'launch-2' });
    run.send({ type: 'idle-release', sessionId: 's1' });
    run.send({ type: 'release-cancelled', sessionId: 's1' });

    expect(facts(run)).toEqual([
      'new-session: session-opened',
      'session-started: session-started',
      'state-observed: observed',
      'conversation-title: conversation-titled',
      'item-session: item-session-started',
      'item-session: item-session-asked (refused)',
    ]);
    // A refused request is worded by what it asked.
    expect(run.views().flatMap((view) => (view as HistoryView).sections.flatMap((section) => section.entries)).find((entry) => entry.refused !== null)).toMatchObject({
      category: 'you',
      text: 'You asked for a new session in this work item',
      refused: 'A session of this work item is in a turn. Wait for it to end, or stop it, before starting a new conversation.',
    });
  });

  it('words those runs from the facts their transitions recorded, a refusal from what it asked, and other events from their changes', () => {
    const facts = (run: Run, ticketId: number) => run.store.ticketHistory(ticketId)!.events.filter((event) => event.type !== 'wake').map((event) => `${event.type}: ${event.fact?.type ?? '-'}`);
    const wakes = (run: Run, ticketId: number) => run.store.ticketHistory(ticketId)!.events.filter((event) => event.type === 'wake').map((event) => `${event.type}: ${event.fact?.type ?? '-'}`);

    expect(facts(workRun(), 1)).toEqual([
      'poll: polled',
      'triage-succeeded: triaged',
      'snooze: snoozed',
      'snooze: snoozed',
      'restore: unsnoozed',
      'snooze: snoozed',
      'restore: unsnoozed',
      'comment: commented',
      'comment: commented',
      'start: started',
      'session-started: session-started',
      'report: report',
      'report: report',
      'report: report',
      'report: report',
      'move: moved',
      'move: moved',
      'reset-position: position-reset',
      'mark-done: marked-done',
      'report: report',
    ]);
    // A refused Approve records what was asked; the markers that hold and restore the approval record what they observed.
    expect(facts(approvalRun(), 1)).toEqual([
      'poll: polled',
      'triage-succeeded: triaged',
      'start: started',
      'session-started: session-started',
      'report: report',
      'state-observed: observed',
      'state-observed: observed',
      'approve: approved',
      'state-observed: observed',
      'state-observed: observed',
      'stop: stop-asked',
      'stop-succeeded: stopped',
      'approve: approved',
      'session-started: session-started',
      'report: report',
    ]);
    // A done report records its fact; a done check's second read, stale or not, is worded from its changes.
    expect(facts(doneCheckRun(), 1).slice(-3)).toEqual(['session-started: session-started', 'report: report', 'done-checked: done-check-read']);
    expect(facts(doneCheckRun(), 2).slice(-2)).toEqual(['report: report', 'report: report']);
    expect(facts(approvalRun(), 2).slice(-5)).toEqual(['session-started: session-started', 'report: report', 'state-observed: observed', 'mark-done: marked-done', 'reopen: reopened']);
    // A refused handoff and a refused follow-up record the report.
    expect(facts(handoffRun(), 1).slice(-7)).toEqual(['report: report', 'report: report', 'report: report', 'report: report', 'report: report', 'report: report', 'report: report']);
    expect(facts(handoffRun(), 2)).toEqual(['report: report']);
    expect(facts(triageRun(), 1)).toEqual(['poll: polled', 'triage-succeeded: triaged']);
    // The late success and failure for ended attempts add no event.
    expect(facts(triageRun(), 2)).toEqual(['poll: polled', 'triage-failed: triage-failed']);
    expect(facts(triageRun(), 3)).toEqual(['poll: polled', 'triage-cancelled: triage-cancelled']);
    expect(facts(triageRun(), 4)).toEqual(['poll: polled', 'triage-succeeded: triaged']);
    expect(facts(poolRun(), 1)).toEqual(['poll: polled', 'pick: picked', 'retriage-pool: pool-retriaged', 'triage-succeeded: triaged', 'pick: picked', 'pick: picked', 'poll: polled']);
    expect(facts(poolRun(), 2)).toEqual(['poll: polled', 'triage-failed: triage-failed', 'retriage-pool: pool-retriaged', 'triage-succeeded: triaged', 'pick: picked']);
    expect(facts(poolRun(), 4).at(-1)).toBe('triage-succeeded: triaged');
    expect(facts(claimRun(), 2).at(-1)).toBe('poll: claim-released');
    // Session starts, stops, limits and observations, and the operator's commands, record their facts; a refused command records what was asked.
    expect(facts(sessionRun(), 1).slice(2)).toEqual([
      'start: started',
      'session-started: session-started',
      'state-observed: observed',
      'state-observed: observed',
      'state-observed: observed',
      'limit-attempt: limit-attempted',
      'limit-attempt: limit-attempted',
      'limit-skipped: limit-skipped',
      'state-observed: observed',
      'state-observed: observed',
      'state-observed: observed',
      'state-observed: observed',
      'limit-found: limit-found',
      'roster: observed',
      'stop-failed: stop-failed',
      'stop-succeeded: stopped',
      'resumed: held-resumed',
    ]);
    expect(facts(sessionRun(), 2).slice(2)).toEqual([
      'start: started',
      'session-start-failed: session-start-failed',
      'retry: retried',
      'retry: retried',
      'session-started: session-started',
      'state-observed: observed',
      'stop: stop-asked',
      'stop-failed: stop-failed',
      'stop: stop-asked',
      'stop-succeeded: stopped',
      'reopen: reopened',
    ]);
    expect(facts(sessionRun(), 3)).toEqual(['poll: polled', 'delete: deleted']);
    expect(facts(sessionRun(), 4).slice(-2)).toEqual(['mark-done: marked-done', 'start: started']);
    expect(facts(adhocRun(), 2)).toEqual(['new-session: session-opened', 'session-started: session-started']);
    expect(facts(adhocRun(), 3)).toEqual(['claim: claim-reported', 'claim: claim-reported']);
    // A schedule's first sighting, and the work the tick started, are worded from their changes.
    expect(facts(scheduleRun(), 1)).toEqual(['schedule: schedule-checked', 'schedule: schedule-due', 'tick: ticked', 'session-started: session-started', 'schedule: schedule-due', 'report: report', 'run-schedule: schedule-run', 'schedule: schedule-changed', 'schedule: schedule-removed']);
    // The server's observations with no fact of their own, such as a start that waits or a lost holder, are worded from their changes.
    expect(facts(observationRun(), 1).slice(4)).toEqual(['state-observed: observed', 'state-observed: observed', 'state-observed: observed', 'state-observed: observed', 'state-observed: observed', 'state-observed: observed', 'state-observed: observed', 'roster: observed', 'roster: observed']);
    expect(facts(observationRun(), 2).slice(3)).toEqual(['session-start-pending: changed', 'session-started: session-started', 'roster: observed', 'roster: observed']);
    expect(facts(observationRun(), 3).slice(-2)).toEqual(['state-observed: observed', 'session-ended: session-end-read']);
    expect(facts(claimReleaseRun(), 2)).toEqual(['claim: claim-reported', 'claim: claim-reported', 'worktree-found: worktree-found', 'mark-done: marked-done']);
    expect(wakes(adhocRun(), 1)).toEqual(['wake: snooze-ended']);

    // One roster read records each session it changed, on either ticket, with its state before and after; a roster's limit reading is not a marker's.
    const roster = observationRun().store.ticketHistory(2)!.events.find((event) => event.type === 'roster')!;

    expect(roster.fact).toEqual({
      type: 'observed',
      from: 'roster',
      limit: null,
      sessions: [
        { sessionId: 's1', workItemId: 1, state: ['running', 'failed'], detail: [null, 'rate_limit'] },
        { sessionId: 's2', workItemId: 2, state: ['running', 'waiting'], detail: [null, PERMISSION_PROMPT] },
      ],
    });
    // A fork records the copy it retired.
    expect(sessionRun().store.ticketHistory(1)!.events.find((event) => event.type === 'roster')!.fact).toEqual({ type: 'observed', from: 'roster', limit: null, sessions: [{ sessionId: 's1', workItemId: 1, retired: 'abc12345', shortId: 'fff00000' }] });
  });
});
