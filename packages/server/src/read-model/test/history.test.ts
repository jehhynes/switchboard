import { Store } from '@switchboard/core/db/store';
import { handle } from '@switchboard/core/transitions/flow';
import { recordRefusal } from '@switchboard/core/transitions/eventLog';
import { parsePlaybook } from '@switchboard/domain/settings/playbook';
import { providerValues } from '@switchboard/domain/providers/provider';
import { reportTools } from '@switchboard/domain/reports/reports';
import type { Change } from '@switchboard/core/db/changes';
import type { FlowEvent } from '@switchboard/core/transitions/flow';
import type { HistoryEvent, TicketHistory } from '@switchboard/core/db/store';
import type { HistoryFact } from '@switchboard/domain/transitions/facts';
import type { Playbook } from '@switchboard/domain/settings/playbook';
import type { Settings } from '@switchboard/domain/settings/settings';
import { CLAUDE_INSTRUCTIONS, CLAUDE_SETTINGS, claudeLaunch, claudeStopTarget, claudeView, PERMISSION_PROMPT, heldRecord } from '@switchboard/claude';
import { describe, expect, it } from 'vitest';
import { durationText, historyView, outcomeText, sessionOpen, timeText } from '../history.js';
import type { Entry } from '../history.js';
import { BUILT_IN_PROVIDERS, DEFAULT_SETTINGS } from '../../test/providers.js';
import { HISTORY_PROVIDERS } from '../../test/viewFixtures.js';
import { migrated } from '../../test/migrated.js';
import { threadRecord } from '@switchboard/codex';
import { BUILT_IN_KEY_LABELS } from '../../test/sourcePlugins.js';
import { moveByEarlierServer } from './snapshotFixtures.js';

const T0 = new Date(2026, 9, 7, 9, 0, 0).getTime();
const MINUTE = 60_000;

const SETTINGS: Settings = {
  ...DEFAULT_SETTINGS,
  sources: { github: { kind: 'github', pollIntervalSeconds: 300, repoRoot: 'D:/git/widgets', triagePlaybook: 'triage:github', setupPrompt: '', namespace: '', options: {} } },
};

function playbooks(): Map<string, Playbook> {
  const entries: Record<string, unknown> = {
    'triage:github': { description: 'Triage', kind: 'triage', template: 'Classify.' },
    'dev:question': { description: 'Answer a question', reports: ['approval'], template: 'Answer {{ticket.title}}.' },
  };

  return new Map(Object.entries(entries).map(([name, entry]) => [name, (parsePlaybook(name, entry, BUILT_IN_PROVIDERS) as { playbook: Playbook }).playbook]));
}

const ISSUE = { sourceKey: '77', ref: '#77', repo: '', sourceId: null, title: 'Inbox badge', url: 'https://github.com/o/r/issues/77', assigned: true, pool: false, sortAt: null, enteredAt: null };

/** Drives a real store through the flow, so the history is what the server would return. */
class Run {
  now = T0;
  #sessions = 0;

  constructor(readonly store: Store = migrated.open()) {}

  send(event: FlowEvent): void {
    this.store.transaction(() => handle(this.store, event, { now: this.now, settings: SETTINGS, playbooks: playbooks(), report: 'report', reports: reportTools(), newSessionId: () => `s${++this.#sessions}`, prepare: () => claudeLaunch(providerValues(SETTINGS.sessions, CLAUDE_SETTINGS), () => 'uuid'), stopTarget: claudeStopTarget, view: claudeView, providerSettings: () => CLAUDE_SETTINGS, providerRefusal: () => null, interactiveRefusal: () => null, instructions: () => CLAUDE_INSTRUCTIONS }));
  }

  history(): TicketHistory {
    // The server sends the history as JSON.
    return JSON.parse(JSON.stringify(this.store.ticketHistory(1))) as TicketHistory;
  }
}

/** Ticket gh 77 through triage, a started session with a stage and a question, and an approval request that the operator approves. */
function approvedRun(store?: Store): Run {
  const run = new Run(store);

  run.send({ type: 'poll', source: 'github', tickets: [ISSUE] });
  run.now += MINUTE;
  run.send({ type: 'triage-succeeded', triageId: 1, context: 'ctx', playbook: 'dev:question', immediacy: null, severity: null, model: 'claude-sonnet-5' });
  run.now += 2 * MINUTE;
  run.send({ type: 'start', workItemId: 1 });
  // A session an earlier server ran in Claude's background service, whose history these tests read (PRD R93).
  run.store.sessions.updateSession('s1', { providerRecord: null, launchId: null });
  run.send({ type: 'session-started', sessionId: 's1', nativeSessionId: 'native-1', shortId: 'abc12345' });
  run.now += MINUTE;
  run.send({ type: 'report', sessionId: 's1', report: { kind: 'stage', stage: 'researching' } });
  run.send({ type: 'state-observed', sessionId: 's1', state: 'waiting', detail: 'Which branch?' });
  run.now += 10 * MINUTE;
  run.send({ type: 'state-observed', sessionId: 's1', state: 'running', detail: null });
  run.send({ type: 'report', sessionId: 's1', report: { kind: 'approval', prompt: '/publish', summary: 'Post the answer', report: 'D:/draft.md' } });
  run.now += 2 * 60 * MINUTE;
  run.send({ type: 'approve', workItemId: 1 });

  return run;
}

function texts(entries: Entry[]): string[] {
  return entries.map((entry) => entry.text);
}

describe('History model', () => {
  it('explains claim and release without exposing assignment keys', () => {
    const run = new Run();
    run.send({ type: 'new-session', repoRoot: 'D:/repo', prompt: 'Prepare fix' });
    run.store.work.updateWorkItem(1, { playbook: 'dev:fix' });
    run.send({ type: 'session-started', sessionId: 's1', nativeSessionId: 'native', shortId: 'native' });
    const event = { type: 'claim' as const, sessionId: 's1', source: 'github', sourceKey: '77', ref: '#77', repo: '', title: 'Fix', url: ISSUE.url, key: 'I:opaque-event-id', release: false, assigned: false };
    run.send(event);
    run.send({ ...event, release: true });
    const view = historyView(run.store.ticketHistory(2)!, run.now, HISTORY_PROVIDERS, BUILT_IN_KEY_LABELS);
    const entries = view.sections.flatMap((section) => section.entries);
    expect(texts(entries)).toContain('Claimed the assignment');
    expect(texts(entries)).toContain('Released the claim');
    expect(JSON.stringify(entries)).not.toContain('opaque-event-id');
  });
  it('says a claim ended with the reporting work item, not what ended that work item (PRD R85)', () => {
    const run = new Run();
    run.send({ type: 'new-session', repoRoot: 'D:/repo', prompt: 'Prepare fix' });
    run.store.work.updateWorkItem(1, { playbook: 'dev:fix' });
    run.send({ type: 'session-started', sessionId: 's1', nativeSessionId: 'native', shortId: 'native' });
    run.send({ type: 'claim', sessionId: 's1', source: 'github', sourceKey: '77', ref: '#77', repo: '', title: 'Fix', url: ISSUE.url, key: 'I:A', release: false, assigned: false });
    run.send({ type: 'mark-done', workItemId: 1 });
    const entries = historyView(run.store.ticketHistory(2)!, run.now, HISTORY_PROVIDERS, BUILT_IN_KEY_LABELS).sections.flatMap((section) => section.entries);
    expect(texts(entries)).toEqual(['Claimed the assignment', 'Claim released when the reporting work item ended']);
  });
  it('words only the ticket entry as the release when the ended claim gives an assigned ticket a work item (PRD R85)', () => {
    const run = new Run();
    run.send({ type: 'new-session', repoRoot: 'D:/repo', prompt: 'Prepare fix' });
    run.store.work.updateWorkItem(1, { playbook: 'dev:fix' });
    run.send({ type: 'session-started', sessionId: 's1', nativeSessionId: 'native', shortId: 'native' });
    run.send({ type: 'claim', sessionId: 's1', source: 'github', sourceKey: '77', ref: '#77', repo: '', title: 'Fix', url: ISSUE.url, key: 'I:A', release: false, assigned: true });
    run.send({ type: 'poll', source: 'github', tickets: [ISSUE] });
    run.send({ type: 'mark-done', workItemId: 1 });
    const sections = historyView(run.store.ticketHistory(2)!, run.now, HISTORY_PROVIDERS, BUILT_IN_KEY_LABELS).sections;
    const ended = sections.flatMap((section) => section.entries).filter((entry) => entry.text === 'Claim released when the reporting work item ended');
    expect(ended).toHaveLength(1);
    expect(sections.find((section) => section.key === 'ticket')!.entries).toContain(ended[0]);
    expect(sections.filter((section) => section.key !== 'ticket').flatMap((section) => texts(section.entries))).not.toContain('Claim released when the reporting work item ended');
  });
  it('says when a schedule came due and when its open run kept it from making another (PRD R82)', () => {
    const store = migrated.open();
    const settings: Settings = { ...SETTINGS, schedules: { cleanup: { playbook: 'dev:question', repoRoot: 'D:/git/widgets', every: 'day', day: null, at: 10 * 60 } } };
    const tick = (now: number) => store.transaction(() => handle(store, { type: 'tick' }, { now, settings, playbooks: playbooks(), report: 'report', reports: reportTools(), newSessionId: () => 's1', prepare: () => claudeLaunch(providerValues(settings.sessions, CLAUDE_SETTINGS), () => 'uuid'), stopTarget: claudeStopTarget, view: claudeView, providerSettings: () => CLAUDE_SETTINGS, providerRefusal: () => null, interactiveRefusal: () => null, instructions: () => CLAUDE_INSTRUCTIONS }));

    tick(T0);
    tick(T0 + 61 * MINUTE);
    tick(T0 + 25 * 60 * MINUTE);

    const view = historyView(JSON.parse(JSON.stringify(store.ticketHistory(1))) as TicketHistory, T0 + 25 * 60 * MINUTE, HISTORY_PROVIDERS, BUILT_IN_KEY_LABELS);

    expect(view.sections[0]!.title).toBe('dev:question');
    expect(texts(view.sections[0]!.entries)).toEqual([`The schedule came due at ${timeText(T0 + 60 * MINUTE)}`]);
    expect(texts(view.sections.at(-1)!.entries)).toEqual(['Switchboard first saw the ticket, assigned to you', `The schedule came due at ${timeText(T0 + 25 * 60 * MINUTE)}; it made no work item, because one is still open`]);
  });

  it('says when a schedule changed, was removed from settings.json and came back (PRD R82)', () => {
    const store = migrated.open();
    const cleanup = { playbook: 'dev:question', repoRoot: 'D:/git/widgets', every: 'day' as const, day: null, at: 10 * 60 };
    const tick = (now: number, schedules: Settings['schedules']) => {
      const settings: Settings = { ...SETTINGS, schedules };
      store.transaction(() => handle(store, { type: 'tick' }, { now, settings, playbooks: playbooks(), report: 'report', reports: reportTools(), newSessionId: () => 's1', prepare: () => claudeLaunch(providerValues(settings.sessions, CLAUDE_SETTINGS), () => 'uuid'), stopTarget: claudeStopTarget, view: claudeView, providerSettings: () => CLAUDE_SETTINGS, providerRefusal: () => null, interactiveRefusal: () => null, instructions: () => CLAUDE_INSTRUCTIONS }));
    };

    tick(T0, { cleanup });
    tick(T0 + MINUTE, { cleanup: { ...cleanup, at: 11 * 60 } });
    tick(T0 + 2 * MINUTE, {});
    tick(T0 + 3 * MINUTE, { cleanup: { ...cleanup, every: null, at: null } });
    tick(T0 + 4 * MINUTE, { cleanup: { ...cleanup, playbook: 'triage:github', at: 12 * 60 } });

    const view = historyView(JSON.parse(JSON.stringify(store.ticketHistory(1))) as TicketHistory, T0 + 4 * MINUTE, HISTORY_PROVIDERS, BUILT_IN_KEY_LABELS);

    // A title changed with the timing heads the entry, the timing under it.
    expect(view.sections.flatMap((section) => section.entries.map((entry) => [entry.text, ...entry.lines]))).toEqual([
      ['Switchboard first saw the ticket, assigned to you'],
      ['Runs every day at 11:00'],
      ['The schedule was removed from settings.json'],
      ['Runs by hand'],
      ['Title: Answer a question → Triage', 'Runs every day at 12:00'],
    ]);
  });

  it("shows an ad-hoc work item's prompt, the edited one after Start with prompt…, and no prompt for a playbook's or a new session (PRD R59, R77, R122)", () => {
    const run = new Run();

    run.send({ type: 'adhoc', prompt: 'Fix the <badge>', repoRoot: 'D:/git/widgets' });
    expect(historyView(run.history(), run.now, HISTORY_PROVIDERS, BUILT_IN_KEY_LABELS).sections[0]!.prompt).toBe('Fix the <badge>');

    run.send({ type: 'start', workItemId: 1, prompt: 'Fix the <badge>\nin the inbox' });
    const section = historyView(run.history(), run.now, HISTORY_PROVIDERS, BUILT_IN_KEY_LABELS).sections[0]!;

    expect(section.prompt).toBe('Fix the <badge>\nin the inbox');
    expect(section.entries.at(-1)).toMatchObject({ text: 'You started it with an edited prompt', detail: 'Fix the <badge>\nin the inbox' });

    run.send({ type: 'new-session', repoRoot: 'D:/git/widgets' });
    expect(historyView(JSON.parse(JSON.stringify(run.store.ticketHistory(2))) as TicketHistory, run.now, HISTORY_PROVIDERS, BUILT_IN_KEY_LABELS).sections[0]!.prompt).toBeNull();
    expect(historyView(approvedRun().history(), T0, HISTORY_PROVIDERS, BUILT_IN_KEY_LABELS).sections[0]!.prompt).toBeNull();
  });

  it('titles an ad-hoc section by how the work item was made (PRD R6, R68, R122)', () => {
    const run = new Run();

    run.send({ type: 'adhoc', prompt: 'Fix the badge', repoRoot: 'D:/git/widgets' });
    run.send({ type: 'new-session', repoRoot: 'D:/git/widgets' });
    run.send({ type: 'session-started', sessionId: 's1', nativeSessionId: 'native-9', shortId: 'feed1234' });

    expect(historyView(run.history(), run.now, HISTORY_PROVIDERS, BUILT_IN_KEY_LABELS).sections[0]!.title).toBe('Ad-hoc prompt');
    expect(historyView(JSON.parse(JSON.stringify(run.store.ticketHistory(2))) as TicketHistory, run.now, HISTORY_PROVIDERS, BUILT_IN_KEY_LABELS).sections[0]!.title).toBe('Session');

    // An earlier server's ticket report keeps the section's origin, and its entry hides the ticket's own field changes (PRD R83, withdrawn).
    moveByEarlierServer(run.store, run.now, 's1', { source: 'github', sourceKey: '115', ref: '#115', repo: '', title: 'Snapshot wrapper', url: 'https://github.com/o/r/issues/115', playbook: null });
    const moved = historyView(JSON.parse(JSON.stringify(run.store.ticketHistory(2))) as TicketHistory, run.now, HISTORY_PROVIDERS, BUILT_IN_KEY_LABELS).sections[0]!;

    expect(moved.title).toBe('Session');
    expect(moved.entries.at(-1)).toMatchObject({ text: 'Moved this work from widgets 2 to gh 115', lines: [] });

    // A later work item of the ticket, here with no playbook loaded to triage it, is not the moved one.
    run.send({ type: 'mark-done', workItemId: 2 });
    run.send({ type: 'poll', source: 'github', tickets: [{ ...ISSUE, sourceKey: '115', ref: '#115', repo: '', url: 'https://github.com/o/r/issues/115' }] });
    const sections = historyView(JSON.parse(JSON.stringify(run.store.ticketHistory(2))) as TicketHistory, run.now, HISTORY_PROVIDERS, BUILT_IN_KEY_LABELS).sections;

    expect(sections.map((section) => section.title)).toEqual(['No playbook yet', 'Session', 'Ticket']);
  });

  it("names each entry by the ID a held session had then, across its ID change (PRD R93)", () => {
    const run = new Run();
    const change = { sessionId: 's1', nativeSessionId: '9e8d7c6b-0000', shortId: '9e8d7c6b', state: 'running' as const, detail: null };

    run.send({ type: 'poll', source: 'github', tickets: [ISSUE] });
    run.send({ type: 'triage-succeeded', triageId: 1, context: 'ctx', playbook: 'dev:question', immediacy: null, severity: null, model: 'claude-sonnet-5' });
    run.send({ type: 'start', workItemId: 1 });
    run.send({ type: 'session-started', sessionId: 's1', nativeSessionId: 'native-1', shortId: 'abc12345' });
    run.now += MINUTE;
    run.send({ type: 'state-observed', sessionId: 's1', state: 'idle', detail: null });
    run.now += MINUTE;
    run.send({ type: 'roster', sessions: [], identities: [change] });
    run.now += MINUTE;
    run.send({ type: 'state-observed', sessionId: 's1', state: 'idle', detail: null });

    const entries = historyView(run.history(), run.now, HISTORY_PROVIDERS, BUILT_IN_KEY_LABELS).sections[0]!.entries;

    expect(texts(entries)).toEqual([
      'Work item created: Triaging',
      'Triage chose dev:question',
      'You started it',
      'Session abc12345 started',
      'Session abc12345 finished its turn',
      'The session continues as 9e8d7c6b',
      'Session 9e8d7c6b finished its turn',
    ]);
    expect(entries[5]).toMatchObject({ detail: 'Session abc12345 is retired.' });
  });

  it('says a triage waits for Start when nothing is newer than the earlier work item (PRD R80)', () => {
    const run = new Run();

    run.send({ type: 'poll', source: 'github', tickets: [ISSUE] });
    run.send({ type: 'triage-succeeded', triageId: 1, context: 'ctx', playbook: 'dev:question', immediacy: null, severity: null, model: 'claude-sonnet-5', stale: true });

    const entries = historyView(run.history(), run.now, HISTORY_PROVIDERS, BUILT_IN_KEY_LABELS).sections[0]!.entries;

    expect(entries[1]!.lines.some((line) => line.startsWith('Error'))).toBe(false);
    expect(texts(entries)).toEqual([
      'Work item created: Triaging',
      'Triage chose dev:question; it waits for Start, because nothing is newer than the earlier work item',
    ]);
  });

  it('turns a run into a work item section of plain entries, with the ticket in its own section', () => {
    const run = approvedRun();
    const view = historyView(run.history(), run.now, HISTORY_PROVIDERS, BUILT_IN_KEY_LABELS);
    const [item, ticket] = view.sections;

    expect(view).toMatchObject({ key: 'gh 77', title: 'Inbox badge' });
    expect(view).toMatchObject({ status: 'Queued', tone: null, playbook: 'dev:question' });
    expect(view.facts).toEqual([`Yours since ${timeText(T0, run.now)}`, 'Waited on you 2h 12m', '1 work item, 1 session, 2h 11m']);
    expect(view.links.map((link) => link.label)).toEqual(['Open ticket']);
    expect(item).toMatchObject({ title: 'dev:question', status: 'Queued', facts: [`Created ${timeText(T0, run.now)}`, '1 session, 2h 11m', 'Waited on you 2h 12m (logged)'] });
    expect(texts(item!.entries)).toEqual([
      'Work item created: Triaging',
      'Triage chose dev:question',
      'You started it',
      'Session abc12345 started',
      'researching',
      'Session abc12345 is waiting for you',
      'Session abc12345 is working',
      'Asked for approval: Post the answer',
      'You approved it',
    ]);
    expect(item!.entries.map((entry) => entry.category)).toEqual(['ticket', 'triage', 'you', 'session', 'state', 'session', 'session', 'report', 'you']);
    expect(item!.entries[0]!.lines).toEqual(['Triage started']);
    expect(item!.entries[1]).toMatchObject({ detail: 'Model: claude-sonnet-5', lines: ['Status: Triaging → Unstarted'] });
    expect(item!.entries[2]).toMatchObject({ tone: 'accent', lines: ['Status: Unstarted → Queued', 'Task prompt written', 'Task session starting in D:/git/widgets', 'Status: Queued → Running'] });
    expect(item!.entries[5]).toMatchObject({ detail: 'Which branch?', tone: 'warning', shortId: 'abc12345', stateChange: true, lines: [] });
    expect(item!.entries[7]).toMatchObject({ tone: 'accent', lines: ['Status: Running → Awaiting approval'] });
    expect(item!.entries[7]!.links.map((link) => [link.label, link.open])).toEqual([['Draft', { type: 'openUrl', url: 'D:/draft.md' }]]);
    expect(ticket).toMatchObject({ key: 'ticket', title: 'Ticket' });
    expect(texts(ticket!.entries)).toEqual(['Switchboard first saw the ticket, assigned to you']);
  });

  it('shows a deleted work item only as the delete in the Ticket section (PRD R120)', () => {
    const run = approvedRun();

    run.send({ type: 'delete', workItemId: 1 });

    const sections = historyView(run.history(), run.now, HISTORY_PROVIDERS, BUILT_IN_KEY_LABELS).sections;

    expect(sections.map((section) => section.key)).toEqual(['ticket']);
    expect(sections[0]!.entries.at(-1)).toMatchObject({ text: 'You deleted a work item', icon: 'trash', category: 'you', lines: [], refused: null });
  });

  it('keeps a refusal that has nothing else to say, such as a stage report without its headline (PRD R59)', () => {
    const run = approvedRun();

    // As the report route records a body it could not read for the session it names.
    run.store.transaction(() => recordRefusal(run.store, { type: 'report', sessionId: 's1', report: { kind: 'stage' } } as FlowEvent, run.now, 'Expected a stage headline.'));

    const entries = historyView(run.history(), run.now, HISTORY_PROVIDERS, BUILT_IN_KEY_LABELS).sections[0]!.entries;

    expect(entries.filter((entry) => entry.refused !== null)).toEqual([expect.objectContaining({ text: 'Refused', refused: 'Expected a stage headline.', tone: 'error' })]);
  });

  it('shows a refusal, a snooze and its end, a reported link and a failed stop with their words and tones', () => {
    const run = approvedRun();

    run.send({ type: 'approve', workItemId: 1 });
    run.send({ type: 'snooze', ticketId: 1, until: run.now + 5 * MINUTE });
    run.now += 10 * MINUTE;
    run.send({ type: 'tick' });
    run.send({ type: 'stop-failed', sessionId: 's1', reason: 'operator', message: 'claude stop exited 1' });
    run.send({ type: 'report', sessionId: 's1', report: { kind: 'link', label: 'PR 12', target: 'https://github.com/o/r/pull/12' } });

    const [item, ticket] = historyView(run.history(), run.now, HISTORY_PROVIDERS, BUILT_IN_KEY_LABELS).sections;
    const refused = item!.entries.find((entry) => entry.refused !== null)!;

    expect(refused).toMatchObject({ text: 'You approved it', refused: 'The work item is not awaiting approval.', tone: 'error' });
    expect(texts(ticket!.entries).slice(-2)).toEqual([`You snoozed it until ${timeText(T0 + 139 * MINUTE)}`, 'Snooze ended']);
    expect(item!.entries.at(-2)).toMatchObject({ text: 'Stopping the session failed', detail: 'claude stop exited 1', tone: 'error', lines: [] });
    expect(item!.entries.at(-1)!.links).toEqual([{ label: 'PR 12', icon: 'link-external', title: 'https://github.com/o/r/pull/12', open: { type: 'openUrl', url: 'https://github.com/o/r/pull/12' } }]);
  });

  it('opens no Claude session Switchboard did not hold', () => {
    const history = approvedRun().history();
    const session = history.workItems[0]!.sessions[0]!;

    expect(sessionOpen({ ...session, state: 'running' }, HISTORY_PROVIDERS.view({ ...session, state: 'running' }))).toBeNull();
    expect(sessionOpen({ ...session, state: 'idle', released: true }, HISTORY_PROVIDERS.view({ ...session, state: 'idle', released: true }))).toBeNull();
    // An ended session Switchboard never held does not resume.
    expect(sessionOpen({ ...session, state: 'ended', released: true }, HISTORY_PROVIDERS.view({ ...session, state: 'ended', released: true }))).toBeNull();
    expect(sessionOpen({ ...session, state: 'ended', nativeSessionId: null }, HISTORY_PROVIDERS.view({ ...session, state: 'ended', nativeSessionId: null }))).toBeNull();
    expect(sessionOpen({ ...session, state: 'idle', released: true, releasing: true }, HISTORY_PROVIDERS.view({ ...session, state: 'idle', released: true, releasing: true }))).toBeNull();
    // Whether it opens follows the view's held fact, not whether the session takes messages.
    const ended = { ...session, state: 'ended' as const, released: true };
    expect(sessionOpen(ended, { ...HISTORY_PROVIDERS.view(ended), held: true, noMessages: 'Not now.' })).toMatchObject({ type: 'open', sessionId: ended.nativeSessionId });
  });

  it('says a Code Mode session started in Code Mode, and shows it by its Switchboard session ID in every state (PRD R59, R95)', () => {
    const run = new Run();

    run.send({ type: 'poll', source: 'github', tickets: [ISSUE] });
    run.send({ type: 'triage-succeeded', triageId: 1, context: 'ctx', playbook: 'dev:question', immediacy: null, severity: null, model: 'claude-sonnet-5' });
    run.send({ type: 'start', workItemId: 1 });
    run.store.sessions.updateSession('s1', { providerRecord: heldRecord(true) });
    run.send({ type: 'session-started', sessionId: 's1', nativeSessionId: 'native-1', shortId: 'abc12345' });
    run.now += MINUTE;
    run.send({ type: 'state-observed', sessionId: 's1', state: 'waiting', detail: 'Which branch?' });

    const history = run.history();
    const entries = historyView(history, run.now, HISTORY_PROVIDERS, BUILT_IN_KEY_LABELS).sections[0]!.entries;
    // The page shows the session by its work item and Switchboard session ID.
    const open = { type: 'open', sessionId: 's1', cwd: 'D:/git/widgets', provider: 'claude', session: 's1', workItemId: 1 };
    const link = { label: 'Show session', icon: 'terminal', title: 'Session abc12345 in Code Mode', open };
    const session = history.workItems[0]!.sessions[0]!;

    expect(entries.find((entry) => entry.text.startsWith('Session abc12345 started'))).toMatchObject({ text: 'Session abc12345 started in Code Mode', links: [link] });
    expect(entries.filter((entry) => entry.links.length > 0).map((entry) => entry.links)).toEqual([[link], [link]]);
    // The start of a session Switchboard did not hold keeps its wording, and so does one held without Code Mode, whose link names no Code Mode.
    expect(texts(historyView(approvedRun().history(), run.now, HISTORY_PROVIDERS, BUILT_IN_KEY_LABELS).sections[0]!.entries)).toContain('Session abc12345 started');
    run.store.sessions.updateSession('s1', { providerRecord: heldRecord(false) });
    const plain = historyView(run.history(), run.now, HISTORY_PROVIDERS, BUILT_IN_KEY_LABELS).sections[0]!.entries;
    expect(plain.find((entry) => entry.text.startsWith('Session abc12345 started'))).toMatchObject({ text: 'Session abc12345 started', links: [{ ...link, title: 'Session abc12345' }] });

    for (const state of ['starting', 'running', 'waiting', 'idle', 'ended'] as const) {
      expect(sessionOpen({ ...session, state, released: false }, HISTORY_PROVIDERS.view({ ...session, state, released: false }))).toEqual(open);
    }
  });

  it("opens a Codex thread in Codex, naming it by its thread ID's last 8 characters, and no session an earlier server ran with codex exec", () => {
    const history = approvedRun().history();
    const codex = (execution: 'app-server' | null) => ({ ...history, workItems: history.workItems.map((item) => ({ ...item, sessions: item.sessions.map((session) => ({ ...session, provider: 'codex' as const, shortId: '01a128b1-5384-7b62-a7be-64a4b4c611a9', state: 'ended' as const, released: true, providerRecord: execution === null ? null : threadRecord(null) })) })) });
    const opens = (execution: 'app-server' | null) => historyView(codex(execution), T0, HISTORY_PROVIDERS, BUILT_IN_KEY_LABELS).sections[0]!.entries.filter((entry) => entry.links.some((link) => link.label.startsWith('Open in')));

    expect(opens('app-server')[0]!.links[0]).toMatchObject({ label: 'Open in Codex', title: 'Open session b4c611a9 in Codex', open: { type: 'open', provider: 'codex' } });
    expect(opens(null)).toEqual([]);
  });

  it('words every change an event recorded, leaving out what its headline says', () => {
    const base = approvedRun().history();
    let id = 100;
    const ticket = { ticketId: 1, workItemId: null, sessionId: null };
    const item = { ticketId: 1, workItemId: 1, sessionId: null };
    const session = { ticketId: 1, workItemId: 1, sessionId: 's1' };
    const event = (type: string, changes: Change[], fact: HistoryFact = { type: 'changed' }): HistoryEvent => ({ id: ++id, at: T0, type, actor: 'server', ticketId: null, workItemId: null, sessionId: null, refused: null, fact, changes: [changes] });
    const entry = (one: HistoryEvent) => historyView({ ...base, events: [one] }, T0, HISTORY_PROVIDERS, BUILT_IN_KEY_LABELS).sections[0]!.entries[0]!;
    const blocker = { url: 'https://github.com/o/r/issues/12', ref: '#12', title: 'A' };

    expect(
      historyView(
        {
          ...base,
          workItems: [],
          events: [
            event('poll', [
              { ...ticket, type: 'ticket-added', assigned: false, pool: true, blockers: [blocker] },
              { ...ticket, type: 'assigned', assigned: true },
              { ...ticket, type: 'pool', pool: false },
              { ...ticket, type: 'title', from: 'A', to: 'B' },
              { ...ticket, type: 'field', entity: 'ticket', field: 'url', from: 'https://x/1', to: null },
              { ...ticket, type: 'blockers', from: [blocker], to: [] },
              { ...ticket, type: 'snoozed', snoozed: true, until: null },
              { ...ticket, type: 'snoozed', snoozed: true, until: T0 + MINUTE },
              { ...ticket, type: 'snoozed', snoozed: null, until: T0 + 2 * MINUTE },
              { ...ticket, type: 'snoozed', snoozed: false, until: null },
              { ...ticket, type: 'claim', key: 'I:A' },
              { ...ticket, type: 'claim', key: null },
              { ...ticket, type: 'source-id', sourceId: 'task' },
              { ...ticket, type: 'worktree-added', path: 'D:/wt/77', branch: '77-fix' },
              { ...ticket, type: 'worktree-moved', path: 'D:/wt/78' },
              { ...ticket, type: 'field', entity: 'worktree', field: 'branch', from: '77-fix', to: null },
              { ...ticket, type: 'link-added', label: 'PR' },
              { ...ticket, type: 'link-renamed', from: 'PR', to: 'Pull request' },
              { ...ticket, type: 'triage-added', triageId: 3 },
              { ...ticket, type: 'triage-discarded', triageId: 3 },
            ]),
          ],
        },
        T0,
        HISTORY_PROVIDERS,
        BUILT_IN_KEY_LABELS,
      ).sections[0]!.entries[0],
    ).toMatchObject({
      text: 'Switchboard first saw the ticket, in the pool',
      category: 'ticket',
      lines: [
        'Blocker: #12',
        'Assigned to you',
        'Left the pool',
        'Title: A → B',
        'URL: https://x/1 → —',
        'No open blockers',
        'Snoozed indefinitely',
        `Snoozed until ${timeText(T0 + MINUTE)}`,
        'Snooze ended',
        'Assignment claimed by another session',
        'Claim released',
        'Worktree linked: D:/wt/77 (77-fix)',
        'Worktree: D:/wt/78',
        'Branch: 77-fix → —',
        'Link added: PR',
        'Link renamed: PR → Pull request',
        'Pool triage started',
        'Pool triage discarded',
      ],
    });
    expect(
      entry(
        event('tick', [
          { ...item, type: 'work-item-added', status: 'queued', playbook: 'dev:question' },
          { ...item, type: 'status', from: 'queued', to: 'running', doneReason: null },
          { ...item, type: 'playbook', from: null, to: 'dev:question' },
          { ...item, type: 'playbook', from: 'dev:question', to: 'dev:other' },
          { ...item, type: 'error', error: 'Bad\n thing' },
          { ...item, type: 'error', error: null },
          { ...item, type: 'warning', warning: 'Odd' },
          { ...item, type: 'unassigned', unassigned: true },
          { ...item, type: 'unassigned', unassigned: false },
          { ...item, type: 'task-prompt', written: true },
          { ...item, type: 'task-prompt', written: false },
          { ...item, type: 'field', entity: 'workItem', field: 'titleOrigin', from: null, to: 'generated' },
          { ...item, type: 'triage-added', triageId: 1 },
          { ...item, type: 'triage-attached', triageId: 2 },
          { ...item, type: 'triage-chose', triageId: 1, playbook: 'dev:x' },
          { ...item, type: 'triage-error', triageId: 1, error: 'Timed out' },
          { ...item, type: 'status', from: 'running', to: 'done', doneReason: 'operator' },
          { ...item, type: 'status', from: 'done', to: 'failed', doneReason: null },
        ]),
      ),
    ).toMatchObject({
      text: 'Work item created: Queued, dev:question',
      category: 'session',
      lines: [
        'Status: Queued → Running',
        'Playbook: dev:question',
        'Playbook: dev:question → dev:other',
        'Error: Bad thing',
        'Warning: Odd',
        'Stopped being yours while a session was active',
        'Assigned to you again',
        'Task prompt written',
        'Title from: — → the first message',
        'Triage started',
        'Pool triage attached to the work item',
        'Triage chose dev:x',
        'Triage error: Timed out',
        'Done: marked done',
        'Status: Done → Failed',
      ],
    });
    expect(
      entry(
        event('tick', [
          { ...session, type: 'session-added', kind: 'setup', cwd: 'D:/git/widgets', state: 'starting' },
          { ...session, type: 'session-state', state: ['running', 'waiting'], detail: [null, 'Why?'] },
          { ...session, type: 'session-state', state: ['waiting', 'idle'], detail: null },
          { ...session, type: 'outcome', outcome: [null, 'stopped'], detail: 'Stopped by you.' },
          { ...session, type: 'outcome', outcome: null, detail: 'Later.' },
          { ...session, type: 'released', released: true },
          { ...session, type: 'released', released: false },
          { ...session, type: 'short-id', from: null, to: 'abc12345' },
          { ...session, type: 'field', entity: 'session', field: 'reports', from: ['done'], to: ['done', 'link'] },
        ]),
      ),
    ).toMatchObject({
      text: 'Setup session starting in D:/git/widgets',
      lines: ['session abc12345: running → waiting, Why?', 'session abc12345: waiting → idle', 'Outcome: stopped, Stopped by you.', 'Background process released', 'Background process held again', 'Reports offered: done → done, link'],
    });

    // A headline that says every field leaves out every line but a session's start; one that says a field leaves out that field's line.
    const worktree = event('report', [{ ...ticket, type: 'worktree-added', path: 'D:/wt/77', branch: null }, { ...session, type: 'session-added', kind: 'task', cwd: 'D:/wt/77', state: 'starting' }], { type: 'report', report: { kind: 'worktree', path: 'D:/wt/77' } });
    const playbook = event('report', [{ ...item, type: 'playbook', from: 'dev:question', to: 'dev:review' }, { ...item, type: 'status', from: 'running', to: 'queued', doneReason: null }], { type: 'report', report: { kind: 'playbook', playbook: 'dev:review' } });

    const sections = historyView({ ...base, events: [worktree] }, T0, HISTORY_PROVIDERS, BUILT_IN_KEY_LABELS).sections;

    expect(sections.find((section) => section.key === 'ticket')!.entries[0]).toMatchObject({ text: 'Reported the worktree D:/wt/77', lines: [] });
    expect(sections[0]!.entries[0]).toMatchObject({ text: 'Reported the worktree D:/wt/77', lines: ['Task session starting in D:/wt/77'] });
    expect(entry(playbook)).toMatchObject({ text: 'Handed the work to dev:review', lines: ['Status: Running → Queued'] });
  });

  it("collapses a session's state changed alone, and tones an entry by the status or state it changed to", () => {
    const base = approvedRun().history();
    const session = { ticketId: 1, workItemId: 1, sessionId: 's1' };
    // Each list is one store write's changes.
    const roster = (...changes: Change[][]): Entry =>
      historyView({ ...base, events: [{ id: 900, at: T0, type: 'roster', actor: 'server', ticketId: null, workItemId: null, sessionId: null, refused: null, fact: { type: 'changed' }, changes }] }, T0, HISTORY_PROVIDERS, BUILT_IN_KEY_LABELS).sections[0]!.entries[0]!;
    const idle: Change = { ...session, type: 'session-state', state: ['running', 'idle'], detail: null };

    expect(roster([idle])).toMatchObject({ text: 'session abc12345: running → idle', stateChange: true, tone: null });
    expect(roster([idle, { ...session, type: 'released', released: true }])).toMatchObject({ stateChange: true });
    expect(roster([{ ...session, type: 'released', released: true }], [idle])).toMatchObject({ stateChange: false });
    expect(roster([idle], [{ ...session, workItemId: 1, sessionId: null, type: 'status', from: 'running', to: 'finished', doneReason: null }])).toMatchObject({ stateChange: false, tone: 'accent' });
    expect(roster([{ ...session, type: 'session-state', state: ['idle', 'ended'], detail: null }])).toMatchObject({ stateChange: false });
    expect(roster([idle, { ...session, type: 'short-id', from: 'abc12345', to: 'fff00000' }])).toMatchObject({ stateChange: false });
    expect(roster([{ ...session, type: 'session-state', state: ['running', 'waiting'], detail: [null, 'Why?'] }])).toMatchObject({ tone: 'warning', stateChange: true });
    expect(roster([{ ...session, type: 'session-state', state: ['running', 'failed'], detail: null }])).toMatchObject({ tone: 'error' });
    expect(roster([{ ...session, sessionId: null, type: 'status', from: 'running', to: 'blocked', doneReason: null }])).toMatchObject({ tone: 'warning', stateChange: false });
  });

  it('shows a new question asked while the session was already waiting, with no session link while it runs in its background process', () => {
    const run = approvedRun();

    run.send({ type: 'state-observed', sessionId: 's1', state: 'waiting', detail: 'First question?' });
    run.send({ type: 'state-observed', sessionId: 's1', state: 'waiting', detail: 'Second question?' });

    const entries = historyView(run.history(), run.now, HISTORY_PROVIDERS, BUILT_IN_KEY_LABELS).sections[0]!.entries.slice(-2);

    expect(entries.map((entry) => [entry.text, entry.detail, entry.tone])).toEqual([
      ['Session abc12345 is waiting for you', 'First question?', 'warning'],
      ['Session abc12345 is waiting for you', 'Second question?', 'warning'],
    ]);
    expect(entries[1]!.links).toEqual([]);
  });

  it('names a permission prompt in words, not by its state detail (PRD R70)', () => {
    const run = approvedRun();

    run.send({ type: 'state-observed', sessionId: 's1', state: 'waiting', detail: PERMISSION_PROMPT });

    const entry = historyView(run.history(), run.now, HISTORY_PROVIDERS, BUILT_IN_KEY_LABELS).sections[0]!.entries.at(-1)!;

    expect([entry.text, entry.detail, entry.icon, entry.tone]).toEqual(['Session abc12345 is waiting on a permission prompt', null, 'shield', 'warning']);
  });

  it("words work another work item's or ticket's event caused from its own changes, without that event's headline or refusal", () => {
    const base = approvedRun().history();
    const changes: Change[] = [
      { ticketId: 1, workItemId: 1, sessionId: null, type: 'status', from: 'queued', to: 'running', doneReason: null },
      { ticketId: 1, workItemId: 1, sessionId: 's5', type: 'session-added', kind: 'task', cwd: 'D:/git/widgets', state: 'starting' },
    ];
    // Another work item's Approve, refused there, whose end started this ticket's queued work.
    const other: HistoryEvent = { id: 900, at: T0, type: 'approve', actor: 'operator', ticketId: 2, workItemId: 2, sessionId: null, refused: 'Not awaiting approval.', fact: { type: 'approved' }, changes: [changes] };
    const [entry] = historyView({ ...base, events: [other] }, T0, HISTORY_PROVIDERS, BUILT_IN_KEY_LABELS).sections[0]!.entries;

    expect(entry).toMatchObject({ text: 'Status: Queued → Running', lines: ['Task session starting in D:/git/widgets'], category: 'session', refused: null });

    // An action on another ticket, such as restoring it, that starts this one from the queue is not credited to this ticket.
    const restored = historyView({ ...base, events: [{ ...other, type: 'restore', workItemId: null, refused: null }] }, T0, HISTORY_PROVIDERS, BUILT_IN_KEY_LABELS).sections[0]!.entries[0];

    expect(restored).toMatchObject({ text: 'Status: Queued → Running', category: 'session', refused: null });
  });

  it('adds reply states to their work item, names the state a stage report stored, and keeps a state before a log event at the same time', () => {
    const run = approvedRun();
    const stageAt = T0 + 4 * MINUTE;
    const reply = { sessionId: 's1', workItemId: 1, at: stageAt, headline: 'Reading the code', body: 'Found **two** callers.' };

    run.store.conversations.setState({ id: 'r-1', replyId: 'reply-1', ...reply });
    run.store.conversations.setState({ id: 'r-2', replyId: 'reply-2', ...reply, at: stageAt + MINUTE, headline: 'Headline only', body: null });
    // A refused stage report stored no state.
    run.send({ type: 'report', sessionId: 'missing', report: { kind: 'stage', stage: 'refused stage' } });

    const entries = historyView(run.history(), run.now, HISTORY_PROVIDERS, BUILT_IN_KEY_LABELS).sections[0]!.entries;
    const states = entries.filter((entry) => entry.category === 'state');

    expect(states.map((entry) => [entry.text, entry.stateId, entry.body, entry.stage])).toEqual([
      ['Reading the code', 'r-1', 'Found **two** callers.', false],
      ['researching', `stage-s1-${stageAt}`, null, true],
      ['Headline only', 'r-2', null, false],
    ]);
    expect(states[0]).toMatchObject({ key: 'state:r-1', shortId: 'abc12345', icon: 'pulse', links: [] });
    // Oldest first: the reply state written at the stage report's time comes before the report's log entry.
    expect(entries.indexOf(states[0]!) + 1).toBe(entries.indexOf(states[1]!));
    expect(entries.every((entry, index) => index === 0 || entries[index - 1]!.at <= entry.at)).toBe(true);
  });

  it('words an event by the fact its transition recorded (target-architecture.md § 4.3)', () => {
    const base = approvedRun().history();
    const triaged = base.events.find((event) => event.type === 'triage-succeeded')!;
    const entry = (event: HistoryEvent) => historyView({ ...base, events: [event] }, T0, HISTORY_PROVIDERS, BUILT_IN_KEY_LABELS).sections[0]!.entries[0]!;

    expect(triaged.fact).toEqual({ type: 'triaged', playbook: 'dev:question', immediacy: null, severity: null, model: 'claude-sonnet-5', stale: false });
    expect(entry({ ...triaged, fact: { type: 'triage-failed', error: 'Timed out.' } })).toMatchObject({ text: 'Triage failed', detail: 'Timed out.', tone: 'error', category: 'triage' });
  });

  it('words an event with a stored fact this build does not know by its first change, and shows none without one', () => {
    const base = approvedRun().history();
    const triaged = base.events.find((event) => event.type === 'triage-succeeded')!;
    const event = { ...triaged, fact: { type: 'unknown-fact' } } as unknown as HistoryEvent;
    const entries = (one: HistoryEvent) => historyView({ ...base, events: [one] }, T0, HISTORY_PROVIDERS, BUILT_IN_KEY_LABELS).sections.flatMap((section) => section.entries);
    const chose: Change = { ticketId: 1, workItemId: 1, sessionId: null, type: 'triage-chose', triageId: 1, playbook: 'dev:question' };

    expect(entries({ ...event, changes: [] })).toEqual([]);
    expect(entries({ ...event, changes: [[chose]] })).toEqual([expect.objectContaining({ text: 'Triage chose dev:question', lines: [] })]);
  });

  it('formats times and durations', () => {
    expect(timeText(new Date(2026, 9, 7, 9, 5).getTime(), new Date(2026, 9, 7, 18).getTime())).toBe('9:05 AM');
    expect(timeText(new Date(2026, 9, 7, 9, 5).getTime(), new Date(2026, 9, 8).getTime())).toBe('Wed, Oct 7, 9:05 AM');
    expect(timeText(new Date(2025, 9, 7, 9, 5).getTime(), new Date(2026, 9, 8).getTime())).toBe('Tue, Oct 7, 2025, 9:05 AM');
    expect(durationText(59_999)).toBe('59s');
    expect(durationText(3_600_000)).toBe('1h 0m');
    expect(durationText(86_400_000 + 3_600_000)).toBe('1d 1h');
    expect(durationText(-5)).toBe('0s');
  });
});

describe('outcomeText', () => {
  it("words a done report a log holds as waiting for the second read as a check that the ticket left you, keeping its time, and leaves other details as stored", () => {
    expect(outcomeText('Waiting to read the ticket again; it was still assigned at 2026-10-13T16:25:13.183Z.')).toBe('Checking that the ticket left you; it was still assigned at 2026-10-13T16:25:13.183Z.');
    expect(outcomeText('Stopped by you.')).toBe('Stopped by you.');
  });
});
