import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { MARKER_MS, MARKER_SETTLE_MS, MARKER_WATCH_RETRY_MS, conversationRules, markerState, projectSlug, readMarkers } from '@switchboard/claude';
import type { RosterEntry } from '@switchboard/claude';
import type { Exec, ExecResult } from '@switchboard/claude';
import { artifactsDir, BACKOFF_MS, CLI_MARGIN_MS, CONVERSATION_RETENTION, launchOptions, MESSAGES, MIGRATIONS, parsePlaybook, QUESTION_CARD, Store } from '@switchboard/core';
import { recordPath } from '@switchboard/holder';
import type { SessionEntry } from '@switchboard/holder';
import { NotWritten } from '@switchboard/conversation';
import { markOf } from '@switchboard/core/group';
import type { ContextResult, Playbook, PolledTicket, PollResult, Session, SessionRunner, Settings, Source, StartAction, Ticket } from '@switchboard/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../settings/config.js';
import type { HolderConnection } from '../sessions/holder.js';
import { ConversationService } from '../conversation/conversation.js';
import { PageScopes } from '../access/pageScopes.js';
import { WAKE_MS } from '../lifecycle/minuteTimer.js';
import { questionCardOpen } from '../flow/flowRunner.js';
import { repoKeysOf } from '../read-model/snapshot.js';
import { SESSION_RELAUNCHED } from '../sessions/heldSessions.js';
import { RECHECK_MS } from '../sessions/reportService.js';
import { REPORT_CHECK_MS } from '../sources/service.js';
import { triageText } from '../triage/triageRunner.js';
import type { ServiceParts } from '../root.js';
import type { Contributions } from '../contributions.js';
import { doneSince } from '../read-model/rows.js';
import { questionIndex } from '../conversation/questions.js';
import { migrated } from './migrated.js';
import { useServicesHome, T0, home, playbook, PLAYBOOKS, config, ok, fail, issue, deferred, setup, testProviders, fakeRunner, FakeCodex, writeMarker, readMarkersOf } from './servicesFixtures.js';
import { appServerRunner, busyWith, until } from './helpers.js';
import { ServerRestart } from '../lifecycle/restart.js';
import { WORK_ACTIONS } from './workActions.js';
import { heldRecord } from '@switchboard/claude';
import { threadRecord } from '@switchboard/codex';

useServicesHome();

describe('claim reports', () => {
  const url = 'https://github.com/acme/widgets/issues/7';
  const lookup = (key: string | null = 'I:A', assigned = true) => ({ ticket: { sourceKey: '7', ref: '#7', number: '7', repo: '', title: 'Fix', url, open: true }, assignmentKey: key, assigned });
  async function ready() {
    const h = setup();
    h.services.flow.send({ type: 'adhoc', prompt: 'Prepare a fix', repoRoot: 'D:/repo', start: true });
    await h.activity.settled();
    h.store.work.updateWorkItem(1, { playbook: 'dev:fix' });
    h.source.assignmentAt = vi.fn(async () => lookup());
    return h;
  }

  it('claims, reads targets absent from search, and admits a reassignment between polls', async () => {
    const { services, activity, store, source } = await ready();
    expect(await services.reports.claim('s1', url, null)).toEqual({ assignmentKey: 'I:A' });
    const ticket = store.work.findTicket('github', '7')!;
    expect(ticket.number).toBe('7');
    await services.sources.poll('github');
    expect(store.work.ticket(ticket.id)).toMatchObject({ number: '7', assigned: true, claimKey: 'I:A' });
    expect(store.work.workItemsForTicket(ticket.id)).toHaveLength(0);
    source.assignmentAt = async () => lookup('I:B');
    await services.sources.poll('github');
    await activity.settled();
    expect(store.work.ticket(ticket.id)?.claimKey).toBeNull();
    expect(store.work.workItemsForTicket(ticket.id)).toHaveLength(1);
    services.stop(); store.close();
  });

  it("rereads a claimed ticket through its own source whatever board it is on, so leaving the board does not fail the poll (PRD R85)", async () => {
    const { services, store, source } = await ready();
    expect(await services.reports.claim('s1', url, null)).toEqual({ assignmentKey: 'I:A' });
    expect(source.assignmentAt).toHaveBeenLastCalledWith(url, false);
    source.assignmentAt = vi.fn(async (_url: string, anyBoard?: boolean) => (anyBoard === true ? lookup('I:A', false) : null));
    await services.sources.poll('github');

    expect(source.assignmentAt).toHaveBeenCalledWith(url, true);
    expect(services.snapshot().errors.sources).toEqual({});
    expect(store.work.findTicket('github', '7')).toMatchObject({ assigned: false, claimKey: 'I:A' });

    // The owning source releases it off the board, too.
    expect(await services.reports.claim('s1', url, 'I:A')).toEqual({ assignmentKey: null });
    expect(store.work.findTicket('github', '7')).toMatchObject({ claimKey: null });
    services.stop(); store.close();
  });

  it('uses fresh eligibility on release instead of stale stored assignment', async () => {
    const { services, store, source } = await ready();
    await services.reports.claim('s1', url, null);
    await services.sources.poll('github');
    source.assignmentAt = async () => lookup(null, false);
    expect(await services.reports.claim('s1', url, 'I:A')).toEqual({ assignmentKey: null });
    const ticket = store.work.findTicket('github', '7')!;
    expect(store.work.ticket(ticket.id)).toMatchObject({ assigned: false, claimKey: null });
    expect(store.work.workItemsForTicket(ticket.id)).toHaveLength(0);
    services.stop(); store.close();
  });

  it('keeps every ticket unchanged when a claim read fails', async () => {
    const { services, store, source } = await ready();
    await services.reports.claim('s1', url, null);
    await services.sources.poll('github');
    const ticket = store.work.findTicket('github', '7')!;
    source.result = { tickets: [issue('9')] };
    source.assignmentAt = async () => ({ error: 'offline' });
    await services.sources.poll('github');
    expect(store.work.ticket(ticket.id)).toMatchObject({ assigned: true, claimKey: 'I:A' });
    expect(store.work.findTicket('github', '9')).toBeNull();
    expect(await services.reports.claim('s1', url, null)).toEqual({ refused: 'offline' });
    services.stop(); store.close();
  });

  it('does not apply a timed-out claim when the lookup eventually returns', async () => {
    const { services, activity, store, source, late } = await ready();
    const gate = deferred();
    source.assignmentAt = async () => { await gate.promise; return lookup(); };
    const report = services.reports.claim('s1', url, null);
    late.resolve();
    expect(await report).toHaveProperty('refused');
    gate.resolve();
    await activity.settled();
    expect(store.work.findTicket('github', '7')).toBeNull();
    services.stop(); store.close();
  });

  it('serializes a claim lookup with polling', async () => {
    const { services, store, source } = await ready();
    const entered = deferred();
    const gate = deferred();
    source.assignmentAt = async () => { entered.resolve(); await gate.promise; return lookup(); };
    const report = services.reports.claim('s1', url, null);
    await entered.promise;
    await services.sources.poll('github');
    expect(source.polls).toBe(0);
    gate.resolve();
    expect(await report).toEqual({ assignmentKey: 'I:A' });
    await services.sources.poll('github');
    expect(store.work.workItemsForTicket(store.work.findTicket('github', '7')!.id)).toHaveLength(0);
    services.stop(); store.close();
  });

  it('refuses unsupported, unassigned and closed targets', async () => {
    const { services, store, source } = await ready();
    source.assignmentAt = async () => null;
    expect(await services.reports.claim('s1', url, null)).toHaveProperty('refused');
    source.assignmentAt = async () => lookup(null);
    expect(await services.reports.claim('s1', url, null)).toHaveProperty('refused');
    source.assignmentAt = async () => ({ ...lookup(), ticket: { ...lookup().ticket, open: false } });
    expect(await services.reports.claim('s1', url, null)).toHaveProperty('refused');
    expect(store.work.findTicket('github', '7')).toBeNull();
    services.stop(); store.close();
  });
});

describe('Services', () => {
  it('triages with the default provider, falls back from a mismatched model, and follows a provider reload', async () => {
    const cfg = config({ provider: 'codex' });
    cfg.settings.triage = { ...cfg.settings.triage, model: 'claude-sonnet-5-5' };
    const { store, cli, source, services, activity, logs } = setup(cfg);
    source.result = { tickets: [issue('7')] };
    await services.sources.poll('github');
    await activity.settled();
    const codexCall = cli.calls.find((call) => call.includes('--output-schema'));
    expect(codexCall?.[0]).toBe('codex');
    expect(codexCall).not.toContain('--model');
    expect(cli.calls.some((call) => call.includes('-p'))).toBe(false);
    expect(store.work.triage(1)).toMatchObject({ playbook: 'dev:develop', model: null, error: null });
    expect(logs).toContain("triage: the model claude-sonnet-5-5 is not a Codex model, so triage uses Codex's default. Change Settings › Triage › Model.");

    services.config.apply({ ...cfg, settings: { ...cfg.settings, sessions: { ...cfg.settings.sessions, provider: 'claude' } } });
    source.result = { tickets: [issue('7'), issue('8')] };
    await services.sources.poll('github');
    await activity.settled();
    expect(cli.calls.find((call) => call.includes('-p'))?.slice(-2)).toEqual(['--model', 'claude-sonnet-5-5']);
    expect(store.work.triage(2)).toMatchObject({ playbook: 'dev:develop', model: 'claude-sonnet-5-5', error: null });
  });

  it('records Codex triage failures without invoking Claude', async () => {
    const { store, cli, source, services, activity } = setup(config({ provider: 'codex' }));
    cli.codexClassifyResult = fail('Codex quota exhausted');
    source.result = { tickets: [issue('7')] };
    await services.sources.poll('github');
    await activity.settled();
    expect(store.work.triage(1)?.error).toBe('Codex quota exhausted');
    expect(store.work.workItem(1)?.status).toBe('failed');
    expect(cli.calls.some((call) => call.includes('-p'))).toBe(false);
  });
  it('wakes a due snooze on its minute tick, without any other event', async () => {
    vi.useFakeTimers();
    try {
      let now = T0;
      const { store, source, services, onChange } = setup(config(), () => now);
      source.result = { tickets: [issue('5')] };
      store.work.insertTicket({ source: 'github', sourceKey: '5', ref: '#5', repo: '', sourceId: null, title: 'Issue 5', url: 'u', assigned: true, pool: false, snoozed: true, snoozedUntil: T0 + WAKE_MS, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' });
      let changes = 0;
      onChange(() => changes++);
      services.start();

      now = T0 + WAKE_MS - 1;
      await vi.advanceTimersByTimeAsync(WAKE_MS - 1);
      expect(store.work.ticket(1)).toMatchObject({ snoozed: true, snoozedUntil: T0 + WAKE_MS });

      now = T0 + WAKE_MS;
      await vi.advanceTimersByTimeAsync(1);
      expect(store.work.ticket(1)).toMatchObject({ snoozed: false, snoozedUntil: null });
      expect(changes).toBeGreaterThan(0);
      services.stop();
    } finally {
      vi.useRealTimers();
    }
  });


  it("lists worktrees in the default repository's resolved root and offers no pattern as a repo root (PRD R6, R25)", async () => {
    const cfg = config();
    cfg.settings.sources['github'] = { ...cfg.settings.sources['github']!, repoRoot: 'D:/git/{name}', options: { repo: 'acme/widgets' } };
    const { store, cli, source, services, activity } = setup(cfg);
    source.result = { tickets: [{ ...issue('7'), repo: 'acme/widgets' }] };
    await services.sources.poll('github');
    await activity.settled();

    expect(cli.gitCwds[0]).toBe('D:/git/widgets');
    expect(store.work.worktreeFor(1)).toMatchObject({ path: 'D:/git/widgets-wt/7-fix', linkedBy: 'convention' });
    expect(services.snapshot().repoRoots).toEqual(['D:/git/widgets']);
  });
  it('polls, triages through the source and classifier, and starts the chosen playbook', async () => {
    const { store, cli, holder, source, services, activity, onChange } = setup();
    let changes = 0;
    onChange(() => changes++);
    source.result = { tickets: [issue('7')] };
    source.context = async (ticket) => ({ context: `Issue ${ticket.sourceKey} text`, links: [{ label: 'Pull request #70', target: 'https://github.com/o/r/pull/70' }] });

    await services.sources.poll('github');
    await activity.settled();

    expect(store.work.linksFor(1)).toMatchObject([{ label: 'Pull request #70', target: 'https://github.com/o/r/pull/70' }]);
    const classifyCall = cli.calls.find((call) => call[1] === '-p');
    expect(classifyCall?.at(-1)).toContain('Classify.');
    expect(store.work.triage(1)?.context).toBe('Current time: 2026-10-03 12:00 UTC\n\nIssue 7 text');
    expect(store.work.triage(1)).toMatchObject({ playbook: 'dev:develop' });
    const { args } = holder.spawns[0]!;
    const native = args[args.indexOf('--session-id') + 1]!;
    expect(store.sessions.session('s1')).toMatchObject({ shortId: native.slice(0, 8), nativeSessionId: native, state: 'running', cwd: 'D:/git/widgets' });
    expect(store.work.workItem(1)?.status).toBe('running');
    expect(store.work.worktreeFor(1)).toMatchObject({ path: 'D:/git/widgets-wt/7-fix', branch: '7-fix', linkedBy: 'convention' });
    expect(cli.calls.find((call) => call[0] === 'git')).toEqual(['git', 'worktree', 'list', '--porcelain']);
    expect(changes).toBeGreaterThan(3);

    // The next poll gets the tickets the store lists as current, so a source can read again one its search omits (mechanics M46).
    source.result = { tickets: [] };
    await services.sources.poll('github');
    await services.sources.poll('github');
    expect(source.current).toEqual([[], ['7'], []]);
  });

  it('logs a context warning and still triages', async () => {
    const { store, source, services, activity, logs } = setup();
    source.result = { tickets: [issue('7')] };
    source.context = async (ticket) => ({ context: `Issue ${ticket.sourceKey} text`, warning: 'Roles file r.json is not JSON.' });

    await services.sources.poll('github');
    await activity.settled();

    expect(logs).toContain('triage context for #7: Roles file r.json is not JSON.');
    expect(store.work.triage(1)).toMatchObject({ playbook: 'dev:develop', error: null });
  });

  it('records a failed poll from the second in a row, and a failed triage', async () => {
    const { store, cli, source, services, activity, logs } = setup();

    // One failed poll is logged, not shown, and a good poll after it starts the count again.
    source.result = { error: 'GitHub is down.' };
    await services.sources.poll('github');
    expect(services.snapshot().errors.sources).toEqual({});
    expect(logs).toContain('github: poll failed; shown if the next poll fails too: GitHub is down.');
    source.result = { tickets: [] };
    await services.sources.poll('github');
    source.result = { error: 'GitHub is down.' };
    await services.sources.poll('github');
    expect(services.snapshot().errors.sources).toEqual({});

    // A second failure in a row shows, with the latest error.
    source.result = { error: 'The GitHub CLI is not signed in. Run gh auth login.' };
    await services.sources.poll('github');
    expect(services.snapshot().errors.sources).toEqual({ github: 'The GitHub CLI is not signed in. Run gh auth login.' });
    await services.sources.poll('github');
    expect(services.snapshot().errors.sources).toEqual({ github: 'The GitHub CLI is not signed in. Run gh auth login.' });

    source.result = { tickets: [issue('7')] };
    source.context = async () => ({ context: 'Issue 7 text', links: [{ label: 'Pull request #70', target: 'https://github.com/o/r/pull/70' }] });
    cli.classifyResult = fail('API Error: 529');
    await services.sources.poll('github');
    await activity.settled();

    expect(services.snapshot().errors.sources).toEqual({});
    expect(store.work.workItem(1)).toMatchObject({ status: 'failed', error: 'API Error: 529' });
    expect(store.work.linksFor(1)).toEqual([]);

    source.context = async () => ({ error: 'Issue 7 was not found in acme/widgets.' });
    services.flow.send({ type: 'retry', workItemId: 1 });
    await activity.settled();
    expect(store.work.workItem(1)).toMatchObject({ status: 'failed', error: 'Issue 7 was not found in acme/widgets.' });
  });

  it('runs source and roster reads as operations a restart waits for, and skips each the paused server refuses', async () => {
    const { source, services, activity } = setup();
    const gate = deferred();

    source.gate = gate.promise;
    const poll = services.sources.poll('github');
    const roster = services.roster.read();

    expect(busyWith(activity)).toEqual(['a source is being read', 'the session roster is being read']);

    gate.resolve();
    await Promise.all([poll, roster]);
    expect(busyWith(activity)).toEqual([]);
    expect(source.polls).toBe(1);

    const paused = activity.pause();

    await services.sources.poll('github');
    await services.roster.read();
    paused.resume();

    expect(source.polls).toBe(1);
  });

  it('names the triage and the start a server restart waits for while they run, and nothing once settled', async () => {
    const read = deferred();
    const started = deferred();
    const codeMode = fakeRunner({ start: async (action) => (await started.promise, { shortId: 'short', nativeSessionId: action.nativeSessionId!, launchId: action.launchId! }) });
    const { store, source, services, activity } = setup(config(), () => T0, { codeMode });

    expect(busyWith(activity)).toEqual([]);

    source.result = { tickets: [issue('8')] };
    source.context = async (ticket) => (await read.promise, { context: `Issue ${ticket.sourceKey} text` });
    await services.sources.poll('github');
    expect(busyWith(activity)).toEqual(['a triage is running']);

    read.resolve();
    await until(() => (store.sessions.session('s1') !== null ? true : null));
    expect(busyWith(activity)).toEqual(['a session is starting']);

    started.resolve();
    await activity.settled();
    expect(store.sessions.session('s1')?.state).not.toBe('starting');
    expect(busyWith(activity)).toEqual([]);
  });

  it('skips a flow action the paused server refuses, without logging a failure', async () => {
    const { store, services, activity, logs } = setup();
    const paused = activity.pause();

    // A poll is refused too, so the flow sees the ticket through an event, as one a marker or a report sends while paused.
    services.flow.send({ type: 'poll', source: 'github', tickets: [issue('8')] });
    await activity.settled();
    paused.resume();

    expect(store.work.workItem(1)?.status).toBe('triaging');
    expect(store.work.runningTriages()).toHaveLength(1);
    expect(logs.filter((line) => line.startsWith('action failed'))).toEqual([]);
  });

  it("fails a Code Mode start with Claude's message and ends its process", async () => {
    const { store, holder, source, services, activity } = setup(config({ codeMode: true }));
    // Claude's line when Code Mode cannot start (mechanics M64).
    const off = "Code Mode (experimental) isn't available: it needs settings that Claude Code downloads from Anthropic, and this session doesn't download them (DISABLE_TELEMETRY, DO_NOT_TRACK, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC or CLAUDE_CODE_DISABLE_FEATURE_FLAGS turns that off). Starting with the ordinary tools.";
    holder.output = `Claude Code\n${off}\n`;
    source.result = { tickets: [issue('8')] };

    await services.sources.poll('github');
    await activity.settled();

    expect(store.work.workItem(1)).toMatchObject({ status: 'failed', error: off });
    expect(holder.entries).toMatchObject([{ session: 's1', exitedAt: T0 }]);
  });

  it("keeps Claude's wrapped start refusal readable in the failed work item's snapshot", async () => {
    const { holder, source, services, activity } = setup(config({ codeMode: true }));
    const reason = "Code Mode (experimental) isn't available: for now it only works with Opus 5.5, Sonnet 5.5 and later models.";
    holder.output = reason + '\r\n  Starting\u001b[7;12Hwith the ordinary tools. For details see\u001b[7;57Hhttps://example.org/models.\r\n❯ Reply with OK\r\n· Grooving…';
    source.result = { tickets: [issue('8')] };

    await services.sources.poll('github');
    await activity.settled();

    expect(services.snapshot().workItems).toMatchObject([{ status: 'failed', error: reason + ' Starting with the ordinary tools. For details see https://example.org/models.' }]);
  });

  it('fails a start whose runner throws, so the session does not stay starting and block a restart', async () => {
    const codeMode = fakeRunner({ start: () => Promise.reject(new Error('The holder record is unreadable.')) });
    const { store, source, services, activity } = setup(config(), () => T0, { codeMode });
    source.result = { tickets: [issue('8')] };

    await services.sources.poll('github');
    await activity.settled();

    expect(store.sessions.session('s1')).toMatchObject({ state: 'ended', outcome: 'failed', outcomeDetail: 'The session could not start: The holder record is unreadable.' });
    expect(store.work.workItem(1)).toMatchObject({ status: 'failed', error: 'The session could not start: The holder record is unreadable.' });
    expect(busyWith(activity)).toEqual([]);
  });

  it('keeps a start the runner reports unconfirmed starting, and settles it at the next check with the runner', async () => {
    const reconciled: string[][] = [];
    const codeMode = fakeRunner({
      start: async (action) => ({ shortId: 'short', nativeSessionId: action.nativeSessionId!, launchId: action.launchId!, pending: 'The terminal holder did not confirm the start: The connection closed.' }),
      reconcile: async (sessions) => {
        reconciled.push(sessions.map((session) => session.id));
        return sessions.map((session) => ({ sessionId: session.id, failed: 'The server stopped while the session was starting.' }));
      },
    });
    const { store, source, services, activity } = setup(config(), () => T0, { codeMode });
    source.result = { tickets: [issue('8')] };

    await services.sources.poll('github');
    await activity.settled();

    expect(store.sessions.session('s1')?.state).toBe('starting');
    expect(store.work.workItem(1)).toMatchObject({ status: 'running', error: 'The terminal holder did not confirm the start: The connection closed.' });
    // A restart does not wait for it: the next server settles it when it starts, as this one does at its next check.
    expect(busyWith(activity)).toEqual([]);

    await services.roster.read();
    await activity.settled();

    expect(reconciled).toEqual([['s1']]);
    expect(store.sessions.session('s1')).toMatchObject({ state: 'ended', outcome: 'failed' });
  });

  it("settles the starts a server before provider records left from the records the upgrade fills, failing a codex exec one (PRD R43)", async () => {
    const reconciled: Record<string, Session[]> = {};
    const settles = (runner: string): SessionRunner['reconcile'] => async (sessions) => {
      reconciled[runner] = sessions;
      return sessions.map((session) => ({ sessionId: session.id, started: { shortId: `${session.id}-confirmed`, nativeSessionId: `${session.id}-native` } }));
    };
    const dir = mkdtempSync(join(tmpdir(), 'switchboard-records-'));
    const path = join(dir, 'switchboard.db');
    const version = MIGRATIONS.findIndex((migration) => migration.includes('ADD COLUMN providerRecord'));
    const raw = new DatabaseSync(path);
    raw.exec(`BEGIN; ${MIGRATIONS.slice(0, version).join(';')}; PRAGMA user_version = ${version};
      INSERT INTO tickets (id, source, sourceKey, title, url, assigned, repoRoot) VALUES (1, 'github', '1', 'a', 'u', 1, ''), (2, 'github', '2', 'b', 'u', 1, ''), (3, 'github', '3', 'c', 'u', 1, '');
      INSERT INTO workItems (id, ticketId, status, createdAt, statusAt) VALUES (1, 1, 'running', ${T0}, ${T0}), (2, 2, 'running', ${T0}, ${T0}), (3, 3, 'running', ${T0}, ${T0});
      INSERT INTO sessions (id, workItemId, kind, provider, nativeSessionId, shortId, cwd, state, stateAt, startedAt, released, codeMode, withoutCodeMode, execution, instructionsHash, launchId) VALUES
        ('s1', 1, 'task', 'claude', 's1-uuid', NULL, 'D:/git/widgets', 'starting', ${T0}, ${T0}, 0, 1, 1, NULL, NULL, 'launch-1'),
        ('s2', 2, 'task', 'codex', 's2-thread', 's2-thread', 'D:/git/widgets', 'starting', ${T0}, ${T0}, 0, 0, 0, 'app-server', 'hash-2', 'launch-2'),
        ('s3', 3, 'task', 'codex', NULL, NULL, 'D:/git/widgets', 'starting', ${T0}, ${T0}, 0, 0, 0, NULL, NULL, NULL);
      COMMIT;`);
    raw.close();
    const codeMode = fakeRunner({ reconcile: settles('codeMode') });
    const codexAppServer = fakeRunner({ reconcile: settles('codexAppServer') });
    const store = Store.open(path);
    const { services } = setup(config(), () => T0, { codeMode, codexAppServer }, undefined, {}, { store });

    try {
      await services.startup();

      expect(reconciled['codeMode']?.map((session) => [session.id, session.providerRecord])).toEqual([['s1', heldRecord(false)]]);
      expect(reconciled['codexAppServer']?.map((session) => [session.id, session.providerRecord])).toEqual([['s2', threadRecord({ hash: 'hash-2', compactionId: null })]]);
      expect(store.sessions.session('s1')).toMatchObject({ state: 'running', shortId: 's1-confirmed', launchId: 'launch-1' });
      expect(store.sessions.session('s2')).toMatchObject({ state: 'running', shortId: 's2-confirmed', launchId: 'launch-2' });
      expect(store.sessions.session('s3')).toMatchObject({ state: 'ended', outcome: 'failed', outcomeDetail: 'The server stopped while the session was starting.' });
    } finally {
      services.stop();
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("settles at startup the starts a stopped server left, Claude's and Codex's, each through the runner that started it (PRD R43)", async () => {
    const reconciled: Record<string, string[]> = {};
    const settles = (runner: string): SessionRunner['reconcile'] => async (sessions) => {
      reconciled[runner] = sessions.map((session) => session.id);
      return sessions.map((session) => ({ sessionId: session.id, started: { shortId: `${session.id}-confirmed`, nativeSessionId: `${session.id}-native` } }));
    };
    const codeMode = fakeRunner({ reconcile: settles('codeMode') });
    const codexAppServer = fakeRunner({ reconcile: settles('codexAppServer') });
    const { store, services, activity } = setup(config(), () => T0, { codeMode, codexAppServer });

    services.flow.send({ type: 'adhoc', prompt: 'Claude work', repoRoot: 'D:/git/widgets', start: true, provider: 'claude' });
    services.flow.send({ type: 'adhoc', prompt: 'Codex work', repoRoot: 'D:/git/widgets', start: true, provider: 'codex' });
    await activity.settled();
    // The server stopped before either start returned: the Claude session keeps the IDs stored before its spawn, and the Codex one the thread ID and
    // short ID its runner stores together once the daemon creates the thread.
    store.sessions.updateSession('s1', { state: 'starting', shortId: null });
    store.sessions.updateSession('s2', { state: 'starting', nativeSessionId: 's2-thread', shortId: 's2-thread' });
    const before = { claude: store.sessions.session('s1')!, codex: store.sessions.session('s2')! };

    await services.startup();

    expect(reconciled).toEqual({ codeMode: ['s1'], codexAppServer: ['s2'] });
    expect(store.sessions.session('s1')).toMatchObject({ provider: 'claude', state: 'running', shortId: 's1-confirmed', nativeSessionId: 's1-native', launchId: before.claude.launchId, providerRecord: heldRecord(false) });
    expect(store.sessions.session('s2')).toMatchObject({ provider: 'codex', state: 'running', shortId: 's2-confirmed', nativeSessionId: 's2-native', launchId: before.codex.launchId, providerRecord: threadRecord(null) });
    expect(before.claude.launchId).not.toBeNull();
    expect(before.codex.launchId).not.toBeNull();
    // Settling sends no prompt again: each start ran once.
    expect([codeMode.starts, codexAppServer.starts]).toEqual([['s1'], ['s2']]);
    services.stop();
  });

  it('starts work that waits for a free slot at startup, though no source polls and no session runs (PRD R43)', async () => {
    const codeMode = fakeRunner();
    const { store, services, activity } = setup(config({ concurrency: 1 }), () => T0, { codeMode });

    services.flow.send({ type: 'adhoc', prompt: 'First', repoRoot: 'D:/git/widgets', start: true });
    services.flow.send({ type: 'adhoc', prompt: 'Second', repoRoot: 'D:/git/widgets', start: true });
    await activity.settled();
    expect(codeMode.starts).toEqual(['s1']);
    expect(store.work.workItem(2)).toMatchObject({ status: 'queued' });
    // A database a stopped server left: its session ended while no server ran, which no event told the flow.
    store.sessions.updateSession('s1', { state: 'ended', endedAt: T0, released: true });

    await services.startup();
    await activity.settled();

    expect(codeMode.starts).toEqual(['s1', 's2']);
    expect(store.work.workItem(2)).toMatchObject({ status: 'running' });
    services.stop();
  });

  it('reads at startup no session an earlier server ran with claude --bg or codex exec, so the roster read ends each, and leaves held sessions running (PRD R93, R107)', async () => {
    const codeMode = fakeRunner();
    const codexAppServer = fakeRunner();
    const { store, services, activity } = setup(config({ concurrency: 3 }), () => T0, { codeMode, codexAppServer });

    services.flow.send({ type: 'adhoc', prompt: 'Claude work', repoRoot: 'D:/git/widgets', start: true, provider: 'claude' });
    services.flow.send({ type: 'adhoc', prompt: 'Codex work', repoRoot: 'D:/git/widgets', start: true, provider: 'codex' });
    services.flow.send({ type: 'adhoc', prompt: 'Held work', repoRoot: 'D:/git/widgets', start: true, provider: 'claude' });
    await activity.settled();
    // A database an earlier server left: a session it ran with claude --bg and one with codex exec, beside a held one.
    store.sessions.updateSession('s1', { providerRecord: null, launchId: null });
    store.sessions.updateSession('s2', { providerRecord: null });

    await services.startup();
    await activity.settled();

    expect(store.sessions.session('s1')?.state).toBe('ended');
    expect(store.sessions.session('s2')?.state).toBe('ended');
    expect(store.sessions.session('s3')?.state).toBe('running');
    // Nothing runs them, so nothing is stopped.
    expect([...codeMode.stops, ...codexAppServer.stops]).toEqual([]);
    // Their work items block as for any session that ended without its report.
    expect([1, 2].map((id) => store.work.workItem(id))).toMatchObject([
      { status: 'blocked', error: 'The session ended without reporting done.' },
      { status: 'blocked', error: 'The session ended without reporting done.' },
    ]);
    services.stop();
  });

  it('fails a triage whose context read throws, so it does not stay running and block a restart', async () => {
    const { store, cli, source, services, activity } = setup();
    source.result = { tickets: [issue('7')] };
    source.context = () => Promise.reject(new Error('socket hang up'));

    await services.sources.poll('github');
    await activity.settled();

    expect(store.work.triage(1)).toMatchObject({ error: 'Reading #7 failed: socket hang up', context: null });
    expect(store.work.triage(1)?.endedAt).not.toBeNull();
    expect(store.work.workItem(1)).toMatchObject({ status: 'failed', error: 'Reading #7 failed: socket hang up' });
    expect(cli.calls.filter((call) => call[1] === '-p')).toEqual([]);
    expect(busyWith(activity)).toEqual([]);
  });

  it('fails a triage whose classifier throws', async () => {
    const fake: { exec?: Exec } = {};
    const { store, cli, source, services, activity } = setup(config(), () => T0, undefined, new FakeCodex(), {}, {
      exec: (file, args, options) => (args[0] === '-p' ? Promise.reject(new Error('spawn EPERM')) : fake.exec!(file, args, options)),
    });
    fake.exec = cli.exec;
    source.result = { tickets: [issue('7')] };

    await services.sources.poll('github');
    await activity.settled();

    expect(store.work.workItem(1)).toMatchObject({ status: 'failed', error: 'Triage failed: spawn EPERM' });
    expect(busyWith(activity)).toEqual([]);
  });

  it('fails a triage whose context read outlasts the triage timeout', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const cfg = config();
      cfg.settings = { ...cfg.settings, triage: { ...cfg.settings.triage, timeoutSeconds: 5 } };
      const { store, cli, source, services, activity } = setup(cfg);
      source.result = { tickets: [issue('7')] };
      source.context = () => new Promise(() => {});

      await services.sources.poll('github');
      await vi.advanceTimersByTimeAsync(4_999);
      expect(store.work.workItem(1)?.status).toBe('triaging');

      await vi.advanceTimersByTimeAsync(1);
      await activity.settled();

      expect(store.work.workItem(1)).toMatchObject({ status: 'failed', error: 'The github source did not return #7 within 5 seconds.' });
      expect(cli.calls.filter((call) => call[1] === '-p')).toEqual([]);
      expect(busyWith(activity)).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('leaves a triage the server stopped during its context read to run again, not failed', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { store, source, services, activity } = setup();
      source.result = { tickets: [issue('7')] };
      source.context = () => new Promise(() => {});

      await services.sources.poll('github');
      services.stop();
      await vi.advanceTimersByTimeAsync(180_000);
      await activity.settled();

      expect(store.work.workItem(1)?.status).toBe('triaging');
      expect(store.work.triage(1)).toMatchObject({ endedAt: null, error: null });
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives the classifier only the triage time the context read left, and fails a triage the read used up', async () => {
    let now = T0;
    const timeouts: number[] = [];
    const cfg = config();
    cfg.settings = { ...cfg.settings, triage: { ...cfg.settings.triage, concurrency: 1, timeoutSeconds: 180 } };
    const fake: { exec?: Exec } = {};
    const { store, cli, source, services, activity } = setup(cfg, () => now, undefined, new FakeCodex(), {}, {
      exec: (file, args, options) => {
        if (args[0] === '-p') timeouts.push(options.timeoutMs ?? 0);
        return fake.exec!(file, args, options);
      },
    });
    fake.exec = cli.exec;
    source.result = { tickets: [issue('7'), issue('8')] };
    source.context = async (ticket) => {
      now += ticket.sourceKey === '7' ? 60_000 : 180_000;
      return { context: `Issue ${ticket.sourceKey} text` };
    };

    await services.sources.poll('github');
    await activity.settled();

    expect(timeouts).toEqual([120_000]);
    expect(store.work.triage(1)).toMatchObject({ playbook: 'dev:develop', error: null });
    expect(store.work.workItem(2)).toMatchObject({ status: 'failed', error: 'Triage did not finish within 180 seconds: reading #8 took all of it.' });
  });

  it("observes markers and the holder's list, keeps a held session after its turn, and ends a session whose process exits", async () => {
    const { store, holder, source, services, activity } = setup(config({ installHooks: true }));
    source.result = { tickets: [issue('8')] };
    await services.sources.poll('github');
    await activity.settled();

    writeMarker(store.sessions.session('s1')!, { event: 'PermissionRequest' });
    readMarkersOf(services);
    expect(store.sessions.session('s1')?.state).toBe('waiting');

    writeMarker(store.sessions.session('s1')!, { event: 'Stop', backgroundTasks: 0 });
    await services.roster.read();
    await activity.settled();

    expect(holder.entries).toMatchObject([{ session: 's1', exitedAt: null }]);
    expect(store.sessions.session('s1')).toMatchObject({ state: 'idle', released: false });
    expect(store.work.workItem(1)).toMatchObject({ status: 'blocked', error: 'The session finished its turn without reporting done.' });

    holder.exit('s1', 0);
    await services.roster.read();
    expect(store.sessions.session('s1')).toMatchObject({ state: 'ended', released: true });
    expect(store.sessions.activeSessions()).toEqual([]);
  });

  it('deletes week-old markers of sessions the store does not hold when the server is built, and logs how many', async () => {
    const { store, source, services, activity } = setup(config({ installHooks: true }));
    source.result = { tickets: [issue('8')] };
    await services.sources.poll('github');
    await activity.settled();
    services.close();
    const native = store.sessions.session('s1')!.nativeSessionId!;
    const dir = join(home, '.switchboard', 'activity');
    mkdirSync(dir, { recursive: true });
    const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
    for (const id of [native, 'stranger', 'other']) {
      writeFileSync(join(dir, `${id}.json`), JSON.stringify({ sessionId: id, event: 'Stop' }));
      utimesSync(join(dir, `${id}.json`), old, old);
    }
    writeFileSync(join(dir, 'fresh.json'), JSON.stringify({ sessionId: 'fresh', event: 'Stop' }));

    // A server built on the same store prunes as it registers Claude.
    const { logs } = setup(config({ installHooks: true }), () => T0, undefined, new FakeCodex(), {}, { store });

    expect(readdirSync(dir).sort()).toEqual([`${native}.json`, 'fresh.json'].sort());
    expect(logs).toContain('removed 2 activity markers a week old of sessions the store does not hold');

    // Nothing to remove logs nothing.
    const again = setup(config({ installHooks: true }), () => T0, undefined, new FakeCodex(), {}, { store });
    expect(again.logs.filter((line) => line.startsWith('removed'))).toEqual([]);
  });

  it('deletes week-old markers of unknown sessions again on its timer, also after the poll timers restart', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout', 'Date'] });
    try {
      // A prune every second, so the second passes run no 5 s marker or 30 s roster timer.
      const { services, logs } = setup(config({ installHooks: true }), () => T0, undefined, new FakeCodex(), {}, { providers: testProviders({}, new FakeCodex(), 1_000) });
      const dir = join(home, '.switchboard', 'activity');
      const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
      const stale = (id: string) => {
        writeFileSync(join(dir, `${id}.json`), JSON.stringify({ sessionId: id, event: 'Stop' }));
        utimesSync(join(dir, `${id}.json`), old, old);
      };

      services.start();
      mkdirSync(dir, { recursive: true });
      stale('first');
      await vi.advanceTimersByTimeAsync(1_000);
      expect(existsSync(join(dir, 'first.json'))).toBe(false);

      // Refresh sources replaces the poll timers and must keep the prune timer.
      expect(services.sources.pollNow()).toBeNull();
      stale('second');
      await vi.advanceTimersByTimeAsync(1_000);
      expect(existsSync(join(dir, 'second.json'))).toBe(false);
      expect(logs.filter((line) => line.startsWith('removed 1 activity markers'))).toHaveLength(2);
      services.stop();
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads a marker as soon as the hook writes it, before the marker timer fires', async () => {
    const { store, source, services, activity } = setup(config({ installHooks: true }));
    source.result = { tickets: [issue('8')] };
    await services.sources.poll('github');
    await activity.settled();
    services.start();

    try {
      writeMarker(store.sessions.session('s1')!, { event: 'PermissionRequest' });
      await vi.waitFor(() => expect(store.sessions.session('s1')?.state).toBe('waiting'), { timeout: MARKER_MS / 2 });

      writeMarker(store.sessions.session('s1')!, { event: 'PostToolUse', toolName: 'AskUserQuestion' });
      await vi.waitFor(() => expect(store.sessions.session('s1')?.state).toBe('running'), { timeout: MARKER_MS / 2 });
    } finally {
      services.stop();
    }
  });

  it('takes no marker change before it starts or once it stops, so the startup recovers only work an earlier server left', async () => {
    const { store, source, services, activity } = setup(config({ installHooks: true }));
    source.result = { tickets: [issue('8')] };
    await services.sources.poll('github');
    await activity.settled();
    const unchanged = () => new Promise((resolve) => setTimeout(resolve, MARKER_SETTLE_MS * 6));

    writeMarker(store.sessions.session('s1')!, { event: 'PermissionRequest' });
    await unchanged();
    expect(store.sessions.session('s1')?.state).toBe('running');

    services.start();
    writeMarker(store.sessions.session('s1')!, { event: 'PermissionRequest' });
    await vi.waitFor(() => expect(store.sessions.session('s1')?.state).toBe('waiting'), { timeout: MARKER_MS / 2 });

    services.stop();
    writeMarker(store.sessions.session('s1')!, { event: 'PostToolUse', toolName: 'AskUserQuestion' });
    await unchanged();
    expect(store.sessions.session('s1')?.state).toBe('waiting');
  });

  it('closes the providers it built when a later one cannot be registered, such as an ID registered twice, and leaves the store as it was', () => {
    const closed: string[] = [];
    const store = migrated.open();

    // A source settings.json no longer names, whose state a built sources service would remove.
    store.setSourceEnabled('retired', true);
    const recorded = ([id, contribution]: Contributions['providers'][number]) =>
      [id, { ...contribution, create: (ports: Parameters<typeof contribution.create>[0]) => {
        const provider = contribution.create(ports);
        return { ...provider, close: () => (closed.push(id), provider.close()) };
      } }] as const;
    const [claude, codex] = testProviders();

    expect(() => setup(config({ installHooks: true }), () => T0, undefined, new FakeCodex(), {}, { providers: [recorded(claude!), recorded(codex!), recorded(claude!)], store })).toThrow('The provider claude is registered twice.');
    expect(closed).toEqual(['claude', 'codex']);
    expect([...store.enabledSources()]).toEqual(['retired']);
  });

  it("lets a provider read its ports while it is built, such as a session's conversation rules, which hold the lines of a provider registered before it", () => {
    const [claude, codex] = testProviders();
    let rules: string | null = null;
    const eager = [claude![0], { ...claude![1], create: (ports: Parameters<NonNullable<typeof claude>[1]['create']>[0]) => {
      rules = ports.rules({ id: 's1', workItemId: 1, provider: 'codex', cwd: 'D:/git/widgets' } as Session);
      return claude![1].create(ports);
    } }] as const;

    const { services } = setup(config(), () => T0, undefined, new FakeCodex(), {}, { providers: [codex!, eager] });
    const { view, ask } = services.providers.get('codex')!.instructions.rules;

    expect(rules).toContain(artifactsDir('D:/git/widgets', 1));
    expect(rules).toContain(view);
    expect(rules).toContain(ask);
  });

  it('watches the activity folder again after it is removed', async () => {
    const { store, source, services, activity, logs } = setup(config({ installHooks: true }));
    source.result = { tickets: [issue('8')] };
    await services.sources.poll('github');
    await activity.settled();
    services.start();

    try {
      const dir = join(home, '.switchboard', 'activity');
      // Made again at once, so only the folder's identity shows the watch is stale.
      rmSync(dir, { recursive: true, force: true });
      mkdirSync(dir);
      writeFileSync(join(dir, 'other.json'), '{}');
      await vi.waitFor(() => expect(logs).toContain('marker watch stopped: the activity folder was removed or replaced'), { timeout: MARKER_MS / 2 });
      // The retry, MARKER_WATCH_RETRY_MS later, watches the new folder: a marker written then is read before the marker timer fires.
      await vi.waitFor(
        () => {
          writeMarker(store.sessions.session('s1')!, { event: 'PermissionRequest' });
          expect(store.sessions.session('s1')?.state).toBe('waiting');
        },
        { timeout: MARKER_WATCH_RETRY_MS * 4, interval: 100 },
      );
    } finally {
      services.stop();
    }
  }, MARKER_MS + MARKER_WATCH_RETRY_MS * 4 + 2_000);

  it('takes in the hook markers after worktree discovery, so a marker written during it is not overwritten', async () => {
    const cfg = config({ installHooks: true });
    cfg.settings.sources['github']!.setupPrompt = '/init-worktree {{ticket.sourceKey}}';
    cfg.playbooks = new Map([...PLAYBOOKS, playbook('dev:develop', { description: 'Build it', autoStart: true, requiresWorktree: true, template: 'Build.' })]);
    const { services, activity, store, cli, source } = setup(cfg);
    cli.worktrees = 'worktree D:/git/widgets\nHEAD abc\nbranch refs/heads/master\n';
    source.result = { tickets: [issue('8')] };
    await services.sources.poll('github');
    await activity.settled();

    const write = (event: string, at: number) => writeMarker(store.sessions.session('s1')!, { event, at, backgroundTasks: 0 });

    write('Stop', 1);
    const entered = deferred();
    const gate = deferred();
    cli.gitEntered = entered.resolve;
    cli.gitGate = gate.promise;
    const read = services.roster.read();
    await entered.promise;
    write('UserPromptSubmit', 2);
    readMarkersOf(services);
    expect(store.sessions.session('s1')?.state).toBe('running');

    gate.resolve();
    await read;
    await activity.settled();
    expect(store.sessions.session('s1')).toMatchObject({ state: 'running', released: false, releasing: false, question: null });
    services.stop();
  });

  it('reads the roster again when asked during a read, which may have listed the sessions before the request', async () => {
    const { store, holder, source, services, activity } = setup();
    source.result = { tickets: [issue('8')] };
    await services.sources.poll('github');
    await activity.settled();

    const gate = deferred();
    holder.listGate = gate.promise;
    const first = services.roster.read();
    await until(() => (holder.listGate === null ? true : null));
    // The process exits after the read listed it live.
    holder.exit('s1', 0);
    const second = services.roster.read();
    expect(second).toBe(first);
    gate.resolve();
    await first;

    expect(store.sessions.session('s1')).toMatchObject({ state: 'ended', released: true });
  });

  it('keeps a session whose start is confirmed during a roster read that did not look for it', async () => {
    const { store, holder, source, services, activity } = setup();
    source.result = { tickets: [issue('8')] };
    await services.sources.poll('github');
    await activity.settled();

    const gate = deferred();
    holder.listGate = gate.promise;
    const read = services.roster.read();
    await until(() => (holder.listGate === null ? true : null));

    source.result = { tickets: [issue('8'), issue('9')] };
    await services.sources.poll('github');
    // The held roster read is the only operation left once the start is done.
    await until(() => (busyWith(activity).join() === 'the session roster is being read' ? true : null));
    expect(store.sessions.session('s2')).toMatchObject({ state: 'running' });

    gate.resolve();
    await read;
    expect(store.sessions.session('s2')).toMatchObject({ state: 'running', released: false, releasing: false, question: null });
  });

  it('ignores markers when hooks are off', async () => {
    const { store, source, services, activity } = setup();
    source.result = { tickets: [issue('8')] };
    await services.sources.poll('github');
    await activity.settled();

    services.config.apply(config({ installHooks: false }));
    await activity.settled();
    writeMarker(store.sessions.session('s1')!, { event: 'PermissionRequest' });
    readMarkersOf(services);
    await services.roster.read();

    expect(store.sessions.session('s1')?.state).toBe('running');
  });

  it('links a setup worktree by branch name before the setup session ends', async () => {
    const cfg = config();
    cfg.settings.sources['github']!.setupPrompt = '/init-worktree {{ticket.sourceKey}}';
    cfg.playbooks = new Map([...PLAYBOOKS, playbook('dev:develop', { description: 'Build it', autoStart: true, requiresWorktree: true, template: 'Build.' })]);
    const { store, cli, holder, source, services, activity } = setup(cfg);
    cli.worktrees = 'worktree D:/git/widgets\nHEAD abc\nbranch refs/heads/master\n';
    source.result = { tickets: [issue('8')] };
    await services.sources.poll('github');
    await activity.settled();
    expect(store.sessions.session('s1')).toMatchObject({ kind: 'setup', state: 'running' });

    cli.worktrees += '\nworktree D:/git/widgets-wt/8-new\nHEAD def\nbranch refs/heads/8-new\n';
    holder.exit('s1', 0);
    await services.roster.read();
    await activity.settled();

    expect(store.work.worktreeFor(1)).toMatchObject({ path: 'D:/git/widgets-wt/8-new', linkedBy: 'convention' });
    expect(store.sessions.session('s2')).toMatchObject({ kind: 'task', cwd: 'D:/git/widgets-wt/8-new', state: 'running' });
  });

  it('skips a failed roster read', async () => {
    const { store, holder, source, services, activity, logs } = setup();
    source.result = { tickets: [issue('8')] };
    await services.sources.poll('github');
    await activity.settled();

    holder.listFails = true;
    await services.roster.read();

    expect(store.sessions.session('s1')?.state).toBe('running');
    expect(logs).toEqual([
      'sessions: could not list running Code Mode sessions: The terminal holder did not answer list within 5 seconds; it may have acted on it; trying again',
      'held session list failed: The terminal holder did not answer list within 5 seconds; it may have acted on it.',
    ]);
  });

  it('records reports, validating a worktree with git', async () => {
    const { store, cli, source, services, activity } = setup();
    source.result = { tickets: [issue('8')] };
    await services.sources.poll('github');
    await activity.settled();

    expect(await services.reports.report({ sessionId: 's1', kind: 'stage', stage: 'Planning' })).toEqual({ refused: null });
    expect(store.conversations.workItemState(1)?.headline).toBe('Planning');

    expect(await services.reports.report({ sessionId: 's1', kind: 'worktree', path: 'D:\\git\\widgets-wt\\7-fix\\' })).toEqual({ refused: null });
    expect(store.work.worktreeFor(1)).toMatchObject({ path: 'D:/git/widgets-wt/7-fix', branch: '7-fix', linkedBy: 'report' });
    expect(cli.calls.at(-1)).toEqual(['git', 'worktree', 'list', '--porcelain']);

    expect(await services.reports.report({ sessionId: 's1', kind: 'worktree', path: 'D:/elsewhere' })).toEqual({ refused: 'D:/elsewhere is not a git worktree.' });
    // The flow never sees this report, so the server logs the refusal itself (PRD R59).
    expect(store.ticketHistory(1)!.events.at(-1)).toMatchObject({ type: 'report', actor: 'session', sessionId: 's1', fact: { type: 'report', report: { kind: 'worktree', path: 'D:/elsewhere' } }, refused: 'D:/elsewhere is not a git worktree.' });
    // A request the server rejects keeps only the report's kind and short fields, never its prompt.
    services.reports.refuse('s1', { sessionId: 's1', kind: 'approval', prompt: 'secret plan', summary: 'Fix', report: 7 }, 'Expected {…}.');
    expect(store.ticketHistory(1)!.events.at(-1)).toMatchObject({ type: 'report', sessionId: 's1', fact: { type: 'report', report: { kind: 'approval' } }, refused: 'Expected {…}.' });
    expect(JSON.stringify(store.ticketHistory(1)!.events.at(-1))).not.toContain('secret plan');
    expect(await services.reports.report({ sessionId: 's9', kind: 'done' })).toEqual({ refused: 'Unknown session s9.' });
    expect(await services.reports.report({ sessionId: 's1', kind: 'approval', prompt: '/publish', summary: 'Ready.', report: 'D:/wt/review.md' })).toEqual({ refused: null });
    expect(store.work.workItem(1)?.status).toBe('awaiting-approval');
    expect(store.work.approval(1)).toEqual({ workItemId: 1, prompt: '/publish', summary: 'Ready.', draft: 'D:/wt/review.md', state: 'none', approved: false });
    source.result = { tickets: [] };
    expect(await services.reports.report({ sessionId: 's1', kind: 'done' })).toEqual({ refused: null });
    expect(store.work.workItem(1)?.status).toBe('done');

    source.result = { tickets: [issue('9')] };
    await services.sources.poll('github');
    await activity.settled();
    store.sessions.updateSession('s2', { reports: ['stage', 'link'] });
    expect(await services.reports.report({ sessionId: 's2', kind: 'done' })).toEqual({ refused: "This session's report contract does not offer the done report." });
    expect(store.work.workItem(2)?.status).toBe('running');
  });

  it("puts a work item's comments in the snapshot, oldest first (PRD R87)", async () => {
    const { source, services, activity } = setup();
    source.result = { tickets: [issue('8')] };
    await services.sources.poll('github');
    await activity.settled();

    expect(services.snapshot().workItems[0]?.comments).toEqual([]);
    expect(services.flow.send({ type: 'comment', workItemId: 1, text: 'First' }).refused).toBeNull();
    expect(services.flow.send({ type: 'comment', workItemId: 1, text: 'Second' }).refused).toBeNull();
    expect(services.snapshot().workItems[0]?.comments.map((comment) => comment.text)).toEqual(['First', 'Second']);
  });

});

describe('follow-up actions of a turn end during a failed restart onto a new build (PRD R116)', () => {
  it('starts the queued work item a turn end freed a slot for while the server was paused, once the handover fails, and only once', async () => {
    const held = fakeRunner();
    const { services, activity, store } = setup(config({ concurrency: 1 }), () => T0, { codeMode: held });

    services.flow.send({ type: 'adhoc', prompt: 'first', repoRoot: 'D:/git/widgets', start: true });
    services.flow.send({ type: 'adhoc', prompt: 'second', repoRoot: 'D:/git/widgets', start: true });
    await activity.settled();
    expect(held.starts).toEqual(['s1']);
    expect(store.work.workItemsWithStatus('queued')).toHaveLength(1);

    const logs: string[] = [];
    const restart = new ServerRestart({
      build: 'b1',
      installed: () => 'b2',
      pause: () => activity.pause(),
      successor: async () => ({ pid: 42, cancel: () => undefined, exited: Promise.resolve() }),
      // The first session's turn ends while the server is paused for the handover, which then fails before this server let go of anything.
      handOver: async () => {
        services.flow.send({ type: 'state-observed', sessionId: 's1', state: 'idle', detail: null });
        // The flow gave the queued work item the freed slot; its session starts only once the server runs again.
        expect(store.sessions.session('s2')?.state).toBe('starting');
        expect(held.starts).toEqual(['s1']);
        return { error: 'the handover file could not be written' };
      },
      log: (line) => logs.push(line),
    });

    await restart.check();
    await activity.settled();
    expect(logs).toContain('server: restart failed: the handover file could not be written; this server keeps running');
    expect(store.sessions.session('s1')?.state).toBe('idle');
    expect(held.starts).toEqual(['s1', 's2']);
    expect(store.sessions.session('s2')?.state).not.toBe('starting');

    await services.roster.read();
    await activity.settled();
    expect(held.starts).toEqual(['s1', 's2']);
    services.stop();
  });
});
