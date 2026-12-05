import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { CLAUDE_INSTRUCTIONS, conversationRules, markerState, projectSlug, readMarkers } from '@switchboard/claude';
import type { RosterEntry } from '@switchboard/claude';
import { AppServer, AppServerRunner, CODEX_INSTRUCTIONS, CodexConversationAdapter, CodexTerminals } from '@switchboard/codex';
import type { Json } from '@switchboard/codex';
import type { Exec, ExecResult } from '@switchboard/claude';
import { BACKOFF_MS, CLI_MARGIN_MS, CONVERSATION_RETENTION, MESSAGES, parsePlaybook, QUESTION_CARD, sessionViewOf, Store } from '@switchboard/core';
import { NotWritten } from '@switchboard/conversation';
import { markOf } from '@switchboard/core/group';
import type { ContextResult, Playbook, PolledTicket, PollResult, Session, SessionRunner, Settings, Source, StartAction, StopAction, StopFailure, Ticket } from '@switchboard/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../settings/config.js';
import { PageScopes } from '../access/pageScopes.js';
import { Runtime, WAKE_MS } from '../runtime.js';
import { questionCardOpen } from '../flow/flowRunner.js';
import { repoKeysOf } from '../read-model/snapshot.js';
import { SESSION_RELAUNCHED } from '../sessions/heldSessions.js';
import { RECHECK_MS } from '../sessions/reportService.js';
import { REPORT_CHECK_MS } from '../sources/service.js';
import { triageText } from '../triage/triageRunner.js';
import { BUILT_IN_PROVIDERS } from './providers.js';
import type { RuntimeDeps } from '../runtime.js';
import { doneSince } from '../read-model/rows.js';
import { readModel } from '../read-model/readModel.js';
import { questionIndex } from '../conversation/questions.js';
import { T0, home, playbook, claudeCopy, writeMarker, PLAYBOOKS, config, ok, fail, FakeSource, issue, deferred, FakeCodex, setup, resume, resumedElsewhere, fakeRunner, readMarkersOf } from './runtimeFixtures.js';
import { SERVICE_PROVIDERS } from './helpers.js';
import { ServerRestart } from '../lifecycle/restart.js';
import { LINK_KINDS } from './linkKinds.js';
import { WORK_ACTIONS } from './workActions.js';
import { claudeService } from './claudeService.js';
import { isHeld } from '@switchboard/claude';
import { heldRecord } from '@switchboard/claude';
import { threadRecord } from '@switchboard/codex';

describe('focus (PRD R79)', () => {
  const ISSUE = 'https://github.com/o/r/issues/7';
  const COMMENT = `${ISSUE}#issuecomment-1`;
  const LATER = `${ISSUE}#issuecomment-2`;
  const focused = (focus: string) => ok(JSON.stringify({ subtype: 'success', structured_output: { playbook: 'dev:develop', focus } }));
  const waiting = (): Config => ({
    ...config(),
    playbooks: new Map([playbook('triage:github', { description: 'Triage', kind: 'triage', template: 'Classify.' }), playbook('dev:develop', { description: 'Build it', focus: 'ticket', template: 'Build {{ticket.sourceKey}}.' })]),
  });

  it("offers the source's anchor ids, focuses the ticket after a failed triage, and stores the chosen comment's URL from Retry's triage", async () => {
    const { store, cli, source, runtime, activity } = setup(waiting());
    source.result = { tickets: [{ ...issue('7'), url: ISSUE }] };
    source.context = async () => {
      return {
        context: 'Issue 7 [ticket]\n### alice, 2026-10-01 [c1]\nPlease fix.\n### bob, 2026-10-02 [c2]\nStill broken.',
        anchors: [
          { id: 'ticket', url: ISSUE, page: 'ticket' },
          { id: 'c1', url: COMMENT, page: 'ticket' },
          { id: 'c2', url: LATER, page: 'ticket' },
        ],
      };
    };
    cli.classifyResult = fail('API Error: 529');

    await runtime.sources.poll('github');
    await activity.settled();

    const schema = JSON.parse(cli.calls.find((call) => call[1] === '-p')![5]!);
    expect(schema.properties.focus).toEqual({ type: 'string', enum: ['ticket', 'c1', 'c2'] });
    expect(runtime.snapshot().workItems[0]).toMatchObject({ status: 'failed', focus: ISSUE });

    cli.classifyResult = focused('c1');
    runtime.flow.send({ type: 'retry', workItemId: 1 });
    await activity.settled();
    expect(store.work.triage(2)?.focus).toBe(COMMENT);
    expect(runtime.snapshot().workItems[0]).toMatchObject({ status: 'unstarted', focus: COMMENT });
  });

  it("lists the playbook choices of an unstarted work item, and keeps its focus when Start chooses another (PRD R35)", async () => {
    const cfg = waiting();
    cfg.playbooks.set('dev:other', { ...cfg.playbooks.get('dev:develop')!, name: 'dev:other' });
    const { cli, source, runtime, activity } = setup(cfg);
    source.result = { tickets: [{ ...issue('7'), url: ISSUE }] };
    source.context = async () => ({ context: 'Issue 7 [ticket]\n### alice, 2026-10-01 [c1]\nPlease fix.', anchors: [{ id: 'ticket', url: ISSUE, page: 'ticket' }, { id: 'c1', url: COMMENT, page: 'ticket' }] });
    cli.classifyResult = focused('c1');

    await runtime.sources.poll('github');
    await activity.settled();
    expect(runtime.snapshot().workItems[0]).toMatchObject({ status: 'unstarted', playbook: 'dev:develop', playbookChoices: ['dev:develop', 'dev:other'] });

    expect(runtime.flow.send({ type: 'start', workItemId: 1, playbook: 'dev:other' }).refused).toBeNull();
    expect(runtime.snapshot().workItems[0]).toMatchObject({ playbook: 'dev:other', playbookChoices: [], focus: COMMENT });
  });

  it('focuses the ticket when the source tags no anchors', async () => {
    const { store, cli, source, runtime, activity } = setup(waiting());
    source.result = { tickets: [{ ...issue('7'), url: ISSUE }] };
    cli.classifyResult = focused('c1');

    await runtime.sources.poll('github');
    await activity.settled();

    expect(JSON.parse(cli.calls.find((call) => call[1] === '-p')![5]!).properties).not.toHaveProperty('focus');
    expect(store.work.triage(1)?.focus).toBeNull();
    expect(runtime.snapshot().workItems[0]?.focus).toBe(ISSUE);
  });
});

describe('activity since the earlier work item (PRD R80)', () => {
  const NOTE = 'Earlier work: a dev:question work item for this ticket handled the activity up to 2026-10-03 12:00 UTC, so that activity is background.';

  /** Marks issue 7's first work item done at T0, then reassigns it an hour later, so work item 2 triages to the auto-starting dev:develop. */
  async function reassigned(activityAt: number | null | undefined) {
    let now = T0;
    const cfg = { ...config(), playbooks: new Map([...PLAYBOOKS, playbook('dev:question', { description: 'Answer it', template: 'Answer {{ticket.sourceKey}}.' })]) };
    const env = setup(cfg, () => now);
    env.source.result = { tickets: [issue('7')] };
    env.source.context = async () => ({ context: 'Issue 7 text', ...(activityAt === undefined ? {} : { activityAt }) });
    env.cli.classifyResult = ok(JSON.stringify({ subtype: 'success', structured_output: { playbook: 'dev:question' } }));

    await env.runtime.sources.poll('github');
    await env.activity.settled();
    env.runtime.flow.send({ type: 'mark-done', workItemId: 1 });
    env.source.result = { tickets: [] };
    await env.runtime.sources.poll('github');

    now = T0 + 60 * 60_000;
    env.cli.classifyResult = ok(JSON.stringify({ subtype: 'success', structured_output: { playbook: 'dev:develop' } }));
    env.source.result = { tickets: [issue('7')] };
    await env.runtime.sources.poll('github');
    await env.activity.settled();

    return env;
  }

  it('tells triage that nothing is newer and leaves an auto-starting playbook unstarted when no activity is newer, or there is none', async () => {
    for (const activityAt of [T0 - 60_000, T0, null]) {
      const { store } = await reassigned(activityAt);

      expect(store.work.triage(2)?.context).toBe(`Current time: 2026-10-03 13:00 UTC\n\n${NOTE} Nothing from anyone else in the activity below is newer, so nothing new asks for an action.\n\nIssue 7 text`);
      expect({ activityAt, ...store.work.workItem(2) }).toMatchObject({ activityAt, status: 'unstarted', playbook: 'dev:develop' });
      expect(store.ticketHistory(1)?.events.find((event) => event.type === 'triage-succeeded' && event.workItemId === 2)?.fact).toMatchObject({ type: 'triaged', playbook: 'dev:develop', stale: true });
    }
  });

  it('starts the playbook, naming the earlier work item without saying nothing is newer, when activity is newer or the source reports none', async () => {
    for (const activityAt of [T0 + 1, undefined]) {
      const { store } = await reassigned(activityAt);

      expect(store.work.triage(2)?.context).toBe(`Current time: 2026-10-03 13:00 UTC\n\n${NOTE}\n\nIssue 7 text`);
      expect({ activityAt, status: store.work.workItem(2)?.status }).toEqual({ activityAt, status: 'running' });
      expect(store.ticketHistory(1)?.events.find((event) => event.type === 'triage-succeeded' && event.workItemId === 2)?.fact).toMatchObject({ type: 'triaged', stale: false });
    }
  });
});

describe('ticket reports (PRD R83)', () => {
  const NATIVE = 's1-native';
  const URL = 'https://github.com/o/r/issues/115';
  const found = (open = true) => ({ ticket: { sourceKey: '115', ref: '#115', number: '115', repo: '', title: 'Snapshot wrapper', url: URL, open } });

  /** An ad-hoc work item in D:/git/widgets whose held Claude session s1 runs. */
  async function adhoc(harness = setup(config({ codeMode: true }), () => T0, { codeMode: fakeRunner() })) {
    harness.runtime.flow.send({ type: 'adhoc', prompt: 'Explore snapshots', repoRoot: 'D:/git/widgets', start: true });
    await harness.activity.settled();
    expect(harness.store.sessions.session('s1')).toMatchObject({ nativeSessionId: NATIVE, providerRecord: heldRecord(true) });

    return harness;
  }

  it('asks each enabled source until one has the issue on its board, refuses when none has, and treats a failed read as a refusal (PRD R83)', async () => {
    const cfg = config({ codeMode: true });
    cfg.settings.sources['personal'] = { ...cfg.settings.sources['github']! };
    const personal = new FakeSource();
    const { runtime, source, store } = await adhoc(setup(cfg, () => T0, { codeMode: fakeRunner() }, undefined, { personal }));
    const asked: string[] = [];
    source.ticketAt = async () => (asked.push('github'), null);
    personal.ticketAt = async () => (asked.push('personal'), { ticket: { ...found().ticket, sourceKey: 'o/r#115', ref: 'o/r#115', repo: 'o/r' } });

    expect(await runtime.reports.ticket('s1', URL, null, claudeCopy(NATIVE))).toMatchObject({ key: 'personal o/r#115' });
    expect(asked).toEqual(['github', 'personal']);
    expect(store.work.ticket(1)).toMatchObject({ source: 'personal', sourceKey: 'o/r#115', repo: 'o/r' });

    personal.ticketAt = async () => null;
    expect(await runtime.reports.ticket('s1', 'https://github.com/o/r/issues/9', null, claudeCopy(NATIVE))).toEqual({ refused: 'No enabled source has https://github.com/o/r/issues/9 on its board.' });

    // The owner of a stored issue answers for it; while it is off, no other source may store the issue again.
    expect(runtime.sources.setEnabled('personal', false)).toBeNull();
    source.ticketAt = async () => found();
    expect(await runtime.reports.ticket('s1', URL.toUpperCase().replace('HTTPS://GITHUB.COM', 'https://github.com'), null, claudeCopy(NATIVE))).toEqual({ refused: `${URL.toUpperCase().replace('HTTPS://GITHUB.COM', 'https://github.com')} belongs to personal, which is off. Turn it on in the header.` });
    expect(await runtime.reports.claim('s1', URL, null, claudeCopy(NATIVE))).toEqual({ refused: `${URL} belongs to personal, which is off. Turn it on in the header.` });
    expect(runtime.sources.setEnabled('personal', true)).toBeNull();
    source.ticketAt = async () => ({ error: 'offline' });
    expect(await runtime.reports.ticket('s1', 'https://github.com/o/r/issues/9', null, claudeCopy(NATIVE))).toEqual({ refused: 'offline' });
  });

  it("moves an ad-hoc session's work item onto the issue and answers its key and the playbook's contract, again for a retry and after compaction", async () => {
    const { runtime, activity, source, store } = await adhoc();
    const urls: string[] = [];
    source.ticketAt = async (url) => {
      urls.push(url);
      return found();
    };

    const result = await runtime.reports.ticket('s1', URL, 'dev:develop', claudeCopy(NATIVE));

    expect(result).toEqual({ key: 'github 115', contract: expect.stringMatching(/^Report to Switchboard with these commands:\n/) });
    const { contract } = result as { contract: string };
    expect(contract).toContain('report approval s1 ');
    expect(runtime.reports.contract(NATIVE)?.startsWith(`${contract}\n\n`)).toBe(true);
    expect(urls).toEqual([URL]);
    expect(store.work.ticket(1)).toMatchObject({ source: 'github', sourceKey: '115', number: '115', title: 'Snapshot wrapper', url: URL, assigned: false, adhocKey: '1' });
    expect(runtime.snapshot().workItems).toMatchObject([{ playbook: 'dev:develop', status: 'running', moved: true, ticket: { source: 'github', sourceKey: '115' } }]);
    expect(await runtime.reports.ticket('s1', URL, 'dev:develop', claudeCopy(NATIVE))).toEqual(result);

    // Once the work is done, the issue's return to scope makes a work item of its own, which was not moved.
    runtime.flow.send({ type: 'mark-done', workItemId: 1 });
    expect(runtime.snapshot().workItems.map((item) => [item.id, item.reopenable])).toEqual([[1, true]]);
    source.result = { tickets: [{ ...issue('115'), url: URL }] };
    await runtime.sources.poll('github');
    await activity.settled();
    // Only the ticket's latest work item, once done, can be reopened (PRD R86).
    expect(runtime.snapshot().workItems.map((item) => [item.id, item.moved, item.reopenable])).toEqual([
      [2, false, false],
      [1, true, false],
    ]);
  });

  it('refuses a URL no enabled source has, a closed issue, a failed or late lookup, an unknown session and another copy, and logs each refusal', async () => {
    const { runtime, source, store, late } = await adhoc();
    const refused = async (url = URL, native: string | null = NATIVE, sessionId = 's1') => ((await runtime.reports.ticket(sessionId, url, null, native === null ? {} : claudeCopy(native))) as { refused: string }).refused;

    expect(await refused()).toBe(`No enabled source has ${URL} on its board.`);
    source.ticketAt = async () => null;
    expect(await refused()).toBe(`No enabled source has ${URL} on its board.`);
    source.ticketAt = async () => found(false);
    expect(await refused()).toBe('#115 is closed.');
    source.ticketAt = async () => ({ error: 'Issue #115 was not found in o/r.' });
    expect(await refused()).toBe('Issue #115 was not found in o/r.');
    source.ticketAt = async () => {
      throw new Error('boom');
    };
    expect(await refused()).toBe('Error: boom');
    source.ticketAt = () => new Promise(() => {});
    const pending = refused();
    late.resolve();
    expect(await pending).toBe(`github did not answer within ${REPORT_CHECK_MS / 1000} seconds.`);
    expect(await refused(URL, null, 's9')).toBe('Unknown session s9.');

    source.ticketAt = async () => found();
    expect(await refused(URL, 'old-copy')).toBe('Session old-copy is not the session Switchboard started, so the report was not recorded.');
    // A roster read follows an ID change of the held process while the lookup runs (mechanics M73).
    source.ticketAt = async () => {
      store.sessions.updateSession('s1', { nativeSessionId: 'cleared-copy', shortId: 'cleared-' });
      return found();
    };
    expect(await refused()).toBe('Session s1-nativ is not the session Switchboard started, so the report was not recorded.');
    store.sessions.updateSession('s1', { nativeSessionId: NATIVE, shortId: 's1-short' });
    // The operator turns the source off while the lookup runs.
    source.ticketAt = async () => {
      runtime.sources.setEnabled('github', false);
      return found();
    };
    expect(await refused()).toBe('The github source changed during the lookup. Send the report again.');

    expect(store.work.ticket(1)).toMatchObject({ source: 'adhoc', sourceKey: '1', adhocKey: null });
    expect(store.ticketHistory(1)!.events.filter((event) => event.refused !== null).map((event) => [event.fact, event.refused])).toEqual([
      [{ type: 'report', report: { kind: 'ticket', url: URL } }, `No enabled source has ${URL} on its board.`],
      [{ type: 'report', report: { kind: 'ticket', url: URL } }, `No enabled source has ${URL} on its board.`],
      [{ type: 'report', report: { kind: 'ticket', url: URL } }, '#115 is closed.'],
      [{ type: 'report', report: { kind: 'ticket', url: URL } }, 'Issue #115 was not found in o/r.'],
      [{ type: 'report', report: { kind: 'ticket', url: URL } }, 'Error: boom'],
      [{ type: 'report', report: { kind: 'ticket', url: URL } }, `github did not answer within ${REPORT_CHECK_MS / 1000} seconds.`],
      [{ type: 'report', report: { kind: 'ticket', url: URL } }, 'Session old-copy is not the session Switchboard started, so the report was not recorded.'],
      [{ type: 'report', report: { kind: 'ticket', url: URL } }, 'Session s1-nativ is not the session Switchboard started, so the report was not recorded.'],
      [{ type: 'report', report: { kind: 'ticket', url: URL } }, 'The github source changed during the lookup. Send the report again.'],
    ]);
  });
});


describe('Codex app-server resume (PRD R107)', () => {
  async function stopped(cfg = config({ provider: 'codex' })) {
    // A Codex client the test answers, which no request leaves.
    const appServer = new AppServer({ codexPath: () => 'unused', codexHome: '/test', env: {}, log: () => {}, connect: async () => Promise.reject(new Error('no daemon in tests')) });
    const h = setup(cfg, () => T0, { appServer });
    h.runtime.flow.send({ type: 'adhoc', prompt: 'Do it', repoRoot: 'D:/repo', start: true });
    await h.activity.settled();
    const started = h.store.sessions.session('s1')!;
    expect(started).toMatchObject({ providerRecord: threadRecord(null) });
    h.runtime.flow.send({ type: 'stop-succeeded', sessionId: 's1', reason: 'operator' });
    expect(h.store.sessions.session('s1')).toMatchObject({ state: 'ended' });
    return { ...h, started, appServer };
  }

  it("gives a Codex session Codex's question report, contract paragraph and conversation rules (PRD R70)", async () => {
    const h = setup(config({ provider: 'codex' }));
    h.runtime.flow.send({ type: 'adhoc', prompt: 'Do it', repoRoot: 'D:/repo', start: true });
    await h.activity.settled();
    const session = h.store.sessions.session('s1')!;
    const contract = h.runtime.reports.contract(session.nativeSessionId!, 'resume')!;

    expect(session.reports).toContain('question');
    expect(contract).toContain(`\n\n${CODEX_INSTRUCTIONS.ask}\n\n## Conversation view`);
    expect(contract).toContain(`${CODEX_INSTRUCTIONS.rules.view}\n- Use a question card`);
    expect(contract).toContain(`${CODEX_INSTRUCTIONS.rules.ask}\n\n## Dictated messages`);
    expect(contract).not.toContain(CLAUDE_INSTRUCTIONS.ask);
    expect(contract).not.toContain(CLAUDE_INSTRUCTIONS.rules.ask);
    h.runtime.stop(); h.store.close();
  });

  it("starts a Codex thread with Codex's contract and conversation rules as its developer instructions (PRD R70)", async () => {
    const appServer = new AppServer({ codexPath: () => 'unused', codexHome: '/test', env: {}, log: () => {}, connect: async () => Promise.reject(new Error('no daemon in tests')) });
    const starts: Json[] = [];
    vi.spyOn(appServer, 'request').mockImplementation(async (method, params = {}) => {
      if (method === 'thread/start') {
        starts.push(params);
        return { thread: { id: 'thread-1' } };
      }
      return {};
    });
    const h = setup(config({ provider: 'codex' }), () => T0, { appServer, codexAppServer: undefined });
    h.runtime.flow.send({ type: 'adhoc', prompt: 'Do it', repoRoot: home, start: true });
    await h.activity.settled();

    expect(h.store.sessions.session('s1')).toMatchObject({ nativeSessionId: 'thread-1' });
    expect(starts).toHaveLength(1);
    expect(starts[0]!['developerInstructions']).toContain(CODEX_INSTRUCTIONS.rules.ask);
    expect(starts[0]!['developerInstructions']).not.toContain(CLAUDE_INSTRUCTIONS.rules.ask);
    h.runtime.stop(); h.store.close();
  });

  it("gives Codex's conversation adapter the Codex session of a thread when a later Claude session has the same native ID", async () => {
    const appServer = new AppServer({ codexPath: () => 'unused', codexHome: '/test', env: {}, log: () => {}, connect: async () => Promise.reject(new Error('no daemon in tests')) });
    const listen = vi.spyOn(appServer, 'listen');
    const h = setup(config({ provider: 'codex' }), () => T0, { appServer });
    h.runtime.flow.send({ type: 'adhoc', prompt: 'Do it', repoRoot: 'D:/repo', start: true });
    await h.activity.settled();
    const thread = h.store.sessions.session('s1')!;
    h.runtime.flow.send({ type: 'adhoc', prompt: 'Other', repoRoot: 'D:/repo', start: false });
    const other = h.store.work.workItemsForTicket(h.store.work.tickets('adhoc').at(-1)!.id)[0]!;
    h.store.sessions.insertSession({ ...thread, id: 'claude-1', workItemId: other.id, provider: 'claude', providerRecord: null, startedAt: T0 + 1 });
    const titles: Array<[number, string]> = [];
    const unexpected = () => { throw new Error('Unexpected call'); };

    h.runtime.providers.get('codex')!.conversation({ store: h.store, changed: () => {}, sink: unexpected, screen: unexpected, input: { reserve: unexpected, write: unexpected, cannotType: unexpected }, now: () => T0, newId: () => 'id', providerTitle: (workItemId, title) => titles.push([workItemId, title]), requestsChanged: () => {}, log: () => {} });
    for (const [listener] of listen.mock.calls) listener({ method: 'thread/name/updated', params: { threadId: thread.nativeSessionId!, threadName: 'Named in Codex' } });

    expect(h.store.sessions.sessionByNativeId(thread.nativeSessionId!)!.id).toBe('claude-1');
    expect(titles).toEqual([[thread.workItemId, 'Named in Codex']]);
    h.runtime.stop(); h.store.close();
  });

  it('resumes an ended thread once with the start options, and holds it again under a new launch', async () => {
    const h = await stopped(config({ provider: 'codex', codex: { permissionMode: 'plan', model: 'gpt-test' } }));
    const resumes: Json[] = [];
    vi.spyOn(h.appServer, 'request').mockImplementation(async (method, params = {}) => {
      if (method === 'thread/resume') resumes.push(params);
      return {};
    });
    expect(await Promise.all([resume(h, 's1'), resume(h, 's1')])).toEqual([null, null]);
    // The thread resumes in its folder with the plan mode's read-only sandbox and the configured model (mechanics M95).
    expect(resumes).toEqual([expect.objectContaining({ threadId: h.started.nativeSessionId, excludeTurns: true, cwd: 'D:/repo', approvalPolicy: 'never', approvalsReviewer: 'user', sandbox: 'read-only', model: 'gpt-test' })]);
    expect(h.store.sessions.session('s1')).toMatchObject({ state: 'idle', released: false, endedAt: null });
    expect(h.store.sessions.session('s1')!.launchId).not.toBe(h.started.launchId);
    expect(h.logs).toContain('session s1 resumed in the Codex daemon');
    // A live session is not resumed again.
    expect(await resume(h, 's1')).toBeNull();
    expect(resumes).toHaveLength(1);
    h.runtime.stop(); h.store.close();
  });

  it('leaves the session ended with why when Codex refuses, and follows a resume another Codex client made', async () => {
    const h = await stopped();
    const configure = vi.spyOn(AppServerRunner.prototype, 'configure').mockRejectedValueOnce(new Error('thread not found'));
    expect(await resume(h, 's1')).toContain('thread not found');
    expect(h.store.sessions.session('s1')).toMatchObject({ state: 'ended' });
    configure.mockResolvedValue();
    resumedElsewhere(h, 'unknown-thread');
    resumedElsewhere(h, h.started.nativeSessionId!);
    await h.activity.settled();
    expect(configure).toHaveBeenCalledTimes(2);
    expect(h.store.sessions.session('s1')).toMatchObject({ state: 'idle' });
    h.runtime.stop(); h.store.close();
  });
});

describe('Codex sessions a roster read could not observe', () => {
  it('neither ends a session the read names unobserved nor changes the state it took on during the read', async () => {
    let unknown = false;
    let during = (): void => undefined;
    const codexAppServer: SessionRunner = {
      start: async (action) => ({ shortId: `${action.sessionId}-thread`, nativeSessionId: `${action.sessionId}-thread` }),
      observe: async (sessions) => {
        if (!unknown) return { sessions: sessions.map((session) => ({ sessionId: session.id, state: 'idle' as const, detail: null })) };
        during();
        return { sessions: [], unobserved: sessions.map((session) => session.id) };
      },
      markers: () => new Map(),
      stop: async () => null,
      reconcile: async () => [],
      installHooks: async () => null,
    };
    const h = setup(config({ provider: 'codex' }), () => T0, { codexAppServer });
    h.runtime.flow.send({ type: 'adhoc', prompt: 'Do it', repoRoot: 'D:/repo', start: true });
    await h.activity.settled();
    await h.runtime.roster.read();
    expect(h.store.sessions.session('s1')).toMatchObject({ providerRecord: threadRecord(null), state: 'idle' });

    unknown = true;
    during = () => h.store.sessions.updateSession('s1', { state: 'running', stateDetail: null });
    await h.runtime.roster.read();
    expect(h.store.sessions.session('s1')).toMatchObject({ state: 'running', endedAt: null });
    h.runtime.stop(); h.store.close();
  });
});

describe('Codex sessions with a release pending (architecture.md § Codex runner)', () => {
  it('keeps a session the roster read finds mid-release when the release is cancelled, and ends it when a release completes', async () => {
    let status = 'idle';
    let gate: Promise<void> | null = null;
    let store: Store | null = null;
    const answer = async (method: string): Promise<unknown> => {
      if (method === 'thread/start') return { thread: { id: 's1-thread' } };
      if (method === 'thread/turns/list') return { data: [] };
      if (method === 'thread/read' && gate !== null) await gate;
      return { thread: { id: 's1-thread', status: { type: status } } };
    };
    const appServer = new AppServer({ codexPath: () => 'unused', codexHome: '/test', env: {}, log: () => {}, timeoutMs: 1_000, connect: async (receive) => ({
      close: () => {},
      send(message) {
        if (message['id'] === undefined || message['method'] === undefined) return;
        const method = String(message['method']);
        void (method === 'initialize' ? Promise.resolve({}) : answer(method)).then((result) => receive({ id: message['id'], result: result as Json }));
      },
    }) });
    const codexAppServer = new AppServerRunner({ appServer, session: (id) => store!.sessions.session(id), sessions: () => store!.sessions.startedSessions(), canRevive: () => true, created: () => {}, instructions: () => 'contract', state: () => {}, now: () => T0 });
    const h = setup(config({ provider: 'codex' }), () => T0, { codexAppServer });
    store = h.store;
    vi.spyOn(CodexTerminals.prototype, 'end').mockResolvedValue();
    h.runtime.flow.send({ type: 'adhoc', prompt: 'Do it', repoRoot: join(home, 'repo'), start: true });
    await h.activity.settled();
    h.runtime.flow.send({ type: 'state-observed', sessionId: 's1', state: 'idle', detail: null });
    expect(h.store.sessions.session('s1')).toMatchObject({ providerRecord: threadRecord(null), nativeSessionId: 's1-thread', state: 'idle' });

    // The release waits on its thread read while the roster read runs; the thread then started a turn, so the release is cancelled.
    const held = deferred();
    gate = held.promise;
    status = 'active';
    h.runtime.flow.send({ type: 'idle-release', sessionId: 's1' });
    await vi.waitFor(() => expect(h.store.sessions.session('s1')).toMatchObject({ releasing: true }), { interval: 1 });
    await h.runtime.roster.read();
    expect(h.store.sessions.session('s1')).toMatchObject({ state: 'idle', endedAt: null });
    gate = null; held.resolve();
    await h.activity.settled();
    expect(h.store.sessions.session('s1')).toMatchObject({ state: 'idle', releasing: false, released: false, endedAt: null });

    status = 'idle';
    h.runtime.flow.send({ type: 'idle-release', sessionId: 's1' });
    await h.activity.settled();
    expect(h.store.sessions.session('s1')).toMatchObject({ state: 'ended', releasing: false, released: true });
    h.runtime.stop(); h.store.close(); appServer.close();
  });
});

describe('Codex turn ends during a failed restart onto a new build (PRD R116)', () => {
  /**
   * A started Codex app-server session s1 in its first turn, whose conversation the server has not read yet; `during` ends the turn while the server is
   * paused for a restart whose handover then fails, and `turns` is the thread's history as Codex then answers it.
   */
  async function turnEndDuringFailedHandover(turns: Json[], during: (deliver: (message: Json) => void) => void) {
    let status = 'active';
    let store: Store | null = null;
    let runtime: Runtime | null = null;
    let deliver = (_message: Json): void => undefined;
    const unexpected: string[] = [];
    // The requests a start, a roster read and a conversation read make, answered as Codex answers them; any other request is refused and recorded.
    const answers: Record<string, () => Json> = {
      initialize: () => ({}),
      'thread/start': () => ({ thread: { id: 's1-thread' } }),
      'thread/name/set': () => ({}),
      'turn/start': () => ({ turn: { id: 't1', status: 'inProgress' } }),
      'thread/read': () => ({ thread: { id: 's1-thread', status: { type: status } } }),
      'thread/turns/list': () => ({ data: turns }),
    };
    const appServer = new AppServer({ codexPath: () => 'unused', codexHome: '/test', env: {}, log: () => {}, timeoutMs: 1_000, connect: async (receive) => {
      deliver = receive;
      return {
        close: () => {},
        send(message) {
          if (message['id'] === undefined || message['method'] === undefined) return;
          const method = String(message['method']);
          const answer = answers[method];
          if (answer === undefined) unexpected.push(method);
          void Promise.resolve().then(() => receive(answer === undefined ? { id: message['id'], error: { code: -32601, message: `unexpected ${method}` } } : { id: message['id'], result: answer() }));
        },
      };
    } });
    // The runtime's own Codex runner sends each thread state as a marker, as this one does.
    const codexAppServer = new AppServerRunner({ appServer, session: (id) => store!.sessions.session(id), sessions: () => store!.sessions.startedSessions(), sessionByNative: (id) => store!.sessions.sessionByNativeId(id), canRevive: () => true, created: () => {}, instructions: () => 'contract', state: (sessionId, state, detail) => { runtime!.flow.send({ type: 'state-observed', sessionId, state, detail }); }, now: () => T0 });
    const h = setup(config({ provider: 'codex' }), () => T0, { codexAppServer });
    store = h.store;
    runtime = h.runtime;
    const service = claudeService({ providers: () => SERVICE_PROVIDERS, providerView: (session) => sessionViewOf(BUILT_IN_PROVIDERS, session),
      activity: h.activity,
      store: h.store,
      pageScopes: new PageScopes({ store: { workItem: (id) => h.store.work.workItem(id), ticket: (id) => h.store.work.ticket(id), sessionsFor: (workItemId) => h.store.sessions.sessionsFor(workItemId) }, windows: join(home, 'windows'), newKey: () => 'k' }),
      projectsDir: join(home, 'projects'),
      claudeConfig: join(home, '.claude.json'),
      screen: async () => null,
      input: { reserve: async () => ({ refused: 'unused' }), write: async () => ({ rev: 0 }), cannotType: () => null },
      tracked: () => true,
      now: () => T0,
      newId: () => 'n',
      log: () => {},
      adapters: (_changed, sink) => new Map([['codex', new CodexConversationAdapter({ appServer, runner: codexAppServer, store: h.store, sessionByNativeId: (id) => h.store.sessions.sessionByNativeId(id, 'codex'), sink, now: () => T0, log: () => {}, requestsChanged: () => service.sessionsChanged() })]]),
    });
    h.runtime.flow.setConversationReader({ read: (ids) => service.readNow(ids), catchUp: (id) => service.catchUp(id) });
    h.runtime.flow.send({ type: 'adhoc', prompt: 'Do it', repoRoot: join(home, 'repo'), start: true });
    await h.activity.settled();
    deliver({ method: 'turn/started', params: { threadId: 's1-thread', turn: { id: 't1', status: 'inProgress' } } });
    const item = h.store.sessions.session('s1')!.workItemId;
    expect(h.store.sessions.session('s1')).toMatchObject({ providerRecord: threadRecord(null), state: 'running' });
    expect(h.store.work.workItem(item)?.status).toBe('running');

    const logs: string[] = [];
    const restart = new ServerRestart({
      build: 'b1',
      installed: () => 'b2',
      pause: () => h.activity.pause(),
      successor: async () => ({ pid: 42, cancel: () => undefined, exited: Promise.resolve() }),
      // The turn ends while the server is paused for the handover, which then fails before this server let go of anything.
      handOver: async () => {
        status = 'idle';
        during(deliver);
        deliver({ method: 'turn/completed', params: { threadId: 's1-thread', turn: { id: 't1', status: 'completed' } } });
        return { error: 'the handover file could not be written' };
      },
      log: (line) => logs.push(line),
    });
    await restart.check();
    await h.activity.settled();
    expect(logs).toContain('server: restart failed: the handover file could not be written; this server keeps running');
    // The paused server dropped the turn end.
    expect(h.store.sessions.session('s1')?.state).toBe('running');

    return { ...h, item, unexpected, close: async () => { h.runtime.stop(); await service.stop(); h.store.close(); appServer.close(); } };
  }

  const prompt = { type: 'userMessage', id: 'u1', content: [{ type: 'text', text: 'Do it' }] };

  it('settles a turn end the paused server dropped at the next roster read once the handover fails, so the work item leaves running', async () => {
    const h = await turnEndDuringFailedHandover([{ id: 't1', status: 'completed', items: [prompt, { type: 'agentMessage', id: 'r1', text: 'Done.' }] }], () => {});

    // The roster read the server runs every ROSTER_MS reads the thread's state again.
    await h.runtime.roster.read();
    await h.activity.settled();
    expect(h.store.sessions.session('s1')?.state).toBe('idle');
    expect(h.store.work.workItem(h.item)?.status).not.toBe('running');
    expect(h.unexpected).toEqual([]);
    await h.close();
  });

  it('shows the question card of a turn end the roster read settles after a failed handover, reading the held-back last reply first (PRD R103)', async () => {
    const question = { type: 'agentMessage', id: 'r1', text: 'Before I go on:\n\n1. Which port?\n   - A) 8765\n   - B) 8799' };
    // The last reply arrives live while the server has not read the thread's history yet, so it is held back until that read.
    const h = await turnEndDuringFailedHandover([{ id: 't1', status: 'completed', items: [prompt, question] }], (deliver) => deliver({ method: 'item/completed', params: { threadId: 's1-thread', turnId: 't1', item: question } }));

    await h.runtime.roster.read();
    await h.activity.settled();
    expect(h.store.sessions.session('s1')).toMatchObject({ state: 'idle', stateDetail: QUESTION_CARD });
    expect(h.store.conversations.latestReplies('s1', 10).map((reply) => reply.opening)).toEqual([question.text]);
    // The work item waits on the operator's answer: it stays running, its row is Blocked on you with the Answer a question mark, and the card's question is open.
    const waiting = () => {
      expect(h.store.work.workItem(h.item)?.status).toBe('running');
      const blocked = readModel(h.runtime.snapshot(), T0, 'W', LINK_KINDS, WORK_ACTIONS).groups.find((group) => group.key === 'blocked');
      expect(blocked?.rows.find((row) => row.workItemId === h.item)).toMatchObject({ mark: { kind: 'question', title: 'Answer a question' }, stripe: 'warning' });
      expect(questionCardOpen(h.store, 's1')).toBe(true);
    };
    waiting();

    // A later roster read finds the turn already settled and changes nothing.
    await h.runtime.roster.read();
    await h.activity.settled();
    expect(h.store.sessions.session('s1')).toMatchObject({ state: 'idle', stateDetail: QUESTION_CARD });
    waiting();
    expect(h.unexpected).toEqual([]);
    await h.close();
  });
});

describe("Codex terminals in the holder (architecture.md § Codex runner)", () => {
  async function codexSession(stop: SessionRunner['stop'] = async () => null) {
    const codexAppServer: SessionRunner = {
      start: async (action) => ({ shortId: `${action.sessionId}-thread`, nativeSessionId: `${action.sessionId}-thread` }),
      observe: async (sessions) => ({ sessions: sessions.map((session) => ({ sessionId: session.id, state: 'idle' as const, detail: null })) }),
      markers: () => new Map(),
      stop,
      reconcile: async () => [],
      installHooks: async () => null,
    };
    const h = setup(config({ provider: 'codex' }), () => T0, { codexAppServer });

    h.runtime.flow.send({ type: 'adhoc', prompt: 'Do it', repoRoot: 'D:/repo', start: true });
    await h.activity.settled();
    expect(h.store.sessions.session('s1')).toMatchObject({ providerRecord: threadRecord(null), nativeSessionId: 's1-thread' });

    const ends = vi.spyOn(CodexTerminals.prototype, 'end').mockResolvedValue();

    return { ...h, ends };
  }

  it("ends the session's terminal after a Stop, and not after a Stop that failed", async () => {
    let failure: { error: string } | null = { error: 'Codex has not identified its running turn; try Stop session again.' };
    const h = await codexSession(async () => failure);

    h.store.sessions.updateSession('s1', { state: 'running' });
    h.runtime.flow.send({ type: 'stop', workItemId: h.store.sessions.session('s1')!.workItemId, sessionId: 's1' });
    await h.activity.settled();
    expect(h.ends).not.toHaveBeenCalled();

    failure = null;
    h.runtime.flow.send({ type: 'stop', workItemId: h.store.sessions.session('s1')!.workItemId, sessionId: 's1' });
    await h.activity.settled();
    expect(h.store.sessions.session('s1')).toMatchObject({ state: 'ended' });
    expect(h.ends).toHaveBeenCalledWith('s1');
    h.runtime.stop(); h.store.close();
  });

  it('ends it with an idle release, and keeps it when the thread started a turn and the release was cancelled', async () => {
    let cancel = true;
    const h = await codexSession(async () => (cancel ? { error: 'The Codex thread started a new turn; release was cancelled.', cancelled: true } : null));

    h.runtime.flow.send({ type: 'state-observed', sessionId: 's1', state: 'idle', detail: null });
    h.runtime.flow.send({ type: 'idle-release', sessionId: 's1' });
    await h.activity.settled();
    expect(h.store.sessions.session('s1')).toMatchObject({ releasing: false, released: false });
    expect(h.ends).not.toHaveBeenCalled();

    cancel = false;
    h.runtime.flow.send({ type: 'state-observed', sessionId: 's1', state: 'idle', detail: null });
    h.runtime.flow.send({ type: 'idle-release', sessionId: 's1' });
    await h.activity.settled();
    expect(h.store.sessions.session('s1')).toMatchObject({ state: 'ended', released: true });
    expect(h.ends).toHaveBeenCalledWith('s1');
    h.runtime.stop(); h.store.close();
  });

  it('ends it when its work item is deleted, even when the thread could not be left', async () => {
    const h = await codexSession(async () => ({ error: 'Codex operator failed: closed' }));

    h.runtime.flow.send({ type: 'delete', workItemId: h.store.sessions.session('s1')!.workItemId });
    await h.activity.settled();
    expect(h.store.sessions.session('s1')).toBeNull();
    expect(h.ends).toHaveBeenCalledWith('s1');
    h.runtime.stop(); h.store.close();
  });

  it("reserves a Codex session's input for its current launch", async () => {
    const h = await codexSession();
    const reservation = await h.runtime.held.reserve('s1', h.store.sessions.session('s1')!.launchId ?? null);

    expect('release' in reservation).toBe(true);
    h.runtime.stop(); h.store.close();
  });
});

describe("Codex's Console terminal, a terminal of its own beside its thread (architecture.md § Codex runner)", () => {
  const INSTALLED = 'cccccccccccccccc';

  // The tests above replace the Codex terminals' end; these run the real one.
  beforeEach(() => vi.restoreAllMocks());

  /** A Codex session s1 in a turn of its thread, which has a turn, so its Console terminal can join it; the thread's stops are counted. */
  async function inTurn() {
    const stops: string[] = [];
    const codexAppServer: SessionRunner = {
      start: async (action) => ({ shortId: `${action.sessionId}-thread`, nativeSessionId: `${action.sessionId}-thread` }),
      observe: async (sessions) => ({ sessions: sessions.map((session) => ({ sessionId: session.id, state: 'running' as const, detail: null })) }),
      markers: () => new Map(),
      stop: async (target) => (stops.push(target.sessionId), null),
      reconcile: async () => [],
      installHooks: async () => null,
    };
    const appServer = new AppServer({ codexPath: () => 'unused', codexHome: '/test', env: {}, log: () => {}, timeoutMs: 1_000, connect: async (receive) => ({
      close: () => {},
      send(message) {
        if (message['id'] === undefined || message['method'] === undefined) return;
        const result = message['method'] === 'thread/turns/list' ? { data: [{ id: 'turn-1' }] } : {};
        queueMicrotask(() => receive({ id: message['id'], result: result as Json }));
      },
    }) });
    const h = setup(config({ provider: 'codex' }), () => T0, { codexAppServer, appServer });

    h.runtime.flow.send({ type: 'adhoc', prompt: 'Do it', repoRoot: 'D:/repo', start: true });
    await h.activity.settled();
    h.runtime.flow.send({ type: 'state-observed', sessionId: 's1', state: 'running', detail: null });

    const item = h.store.sessions.session('s1')!.workItemId;
    const terminal = () => h.runtime.providers.get('codex')!.session(h.store.sessions.session('s1')!).terminal!();

    expect(h.store.work.workItem(item)).toMatchObject({ status: 'running' });
    return { ...h, stops, item, terminal, appServer };
  }

  it('starts under its own ID, owned by the session, and its exit neither ends the thread nor blocks the work item', async () => {
    const h = await inTurn();
    const terminal = h.terminal();

    await (terminal.kind === 'client' ? terminal.open() : Promise.reject(new Error('Not a client terminal')));
    expect(h.holder.spawns.map((one) => [one.session, one.owner])).toEqual([[terminal.id, { session: 's1', workItemId: h.item, key: `adhoc ${h.item}`, nativeSessionId: 's1-thread', role: 'console' }]]);
    expect(terminal.id).not.toBe('s1');

    // The operator ends Codex's terminal app, as with Ctrl+C at its prompt; the server reads its sessions and the holder's terminals again.
    h.holder.exit(terminal.id, 0);
    await h.runtime.roster.read();
    h.runtime.wake();
    await h.activity.settled();

    expect(h.stops).toEqual([]);
    expect(h.store.sessions.session('s1')).toMatchObject({ state: 'running', released: false, releasing: false });
    expect(h.store.work.workItem(h.item)).toMatchObject({ status: 'running', error: null });
    expect(h.runtime.held.sessions()).toMatchObject([{ terminal: terminal.id, session: 's1', role: 'console', state: 'running', orphan: false }]);

    // The console starts it again.
    await (terminal.kind === 'client' ? terminal.open() : undefined);
    expect(h.holder.spawns.map((one) => one.session)).toEqual([terminal.id, terminal.id]);
    h.runtime.stop(); h.store.close(); h.appServer.close();
  });

  it('ends in a holder restart without stopping the thread or blocking the work item, and is not resumed', async () => {
    mkdirSync(join(home, '.switchboard', 'holder', INSTALLED), { recursive: true });
    writeFileSync(join(home, '.switchboard', 'holder', INSTALLED, 'holder.js'), '');
    writeFileSync(join(home, '.switchboard', 'holder', 'current.json'), JSON.stringify({ build: INSTALLED }));

    const h = await inTurn();
    const terminal = h.terminal();

    await (terminal.kind === 'client' ? terminal.open() : undefined);
    await h.runtime.roster.read();

    // The holder process is replaced as `HolderLink` replaces it; this one keeps answering as the new holder.
    const link = h.runtime['holder'];
    const connection = await link.find(false);

    if (!('holder' in connection)) throw new Error('no holder');
    link.restart = async () => connection;

    expect(h.runtime.held.restart()).toBeNull();
    await h.activity.settled();

    expect(h.holder.entries.map((one) => [one.session, one.exitedAt === null])).toEqual([[terminal.id, false]]);
    expect(h.stops).toEqual([]);
    expect(h.store.sessions.session('s1')).toMatchObject({ state: 'running', released: false, releasing: false });
    expect(h.store.work.workItem(h.item)).toMatchObject({ status: 'running', error: null });
    expect(h.runtime.held.state()?.restart).toEqual({ state: 'done', at: T0, resumed: 0, failed: [], error: null });
    h.runtime.stop(); h.store.close(); h.appServer.close();
  });
});

describe('rate limits (architecture.md § Rate limits)', () => {
  const RESET = T0 + 2 * 3_600_000;
  const prompt = { type: 'user', message: { role: 'user', content: 'Go.' }, origin: { kind: 'human' } };
  const usage = { type: 'assistant', message: { content: [{ type: 'text', text: "You've hit your 5-hour limit · resets 2:00pm (America/New_York)" }] }, apiError: 'usage_limit_reached', apiErrorParams: { rate_limit_info: { status: 'rejected', resetsAt: RESET / 1000, rateLimitType: 'five_hour' } }, error: 'rate_limit', isApiErrorMessage: true };
  const grace = { type: 'user', message: { role: 'user', content: '[Usage limit reached; a short grace allowance remains …]' }, isMeta: true, usageLimitNote: 'wrap_up' };
  const wait = { type: 'system', subtype: 'informational', content: 'Usage limit reached · continuing automatically at 2:00pm · esc to cancel' };

  function runner(overrides: Partial<SessionRunner> = {}): SessionRunner & { starts: string[] } {
    const starts: string[] = [];

    return {
      start: async (action) => {
        starts.push(action.sessionId);
        return { shortId: `${action.sessionId}-short`, nativeSessionId: `${action.sessionId}-native`, ...(isHeld(action) ? { launchId: `${action.sessionId}-launch` } : {}) };
      },
      observe: async (sessions) => ({ sessions: sessions.map((session) => ({ sessionId: session.id, state: session.state === 'starting' ? ('running' as const) : (session.state as 'running'), detail: session.stateDetail })) }),
      markers: () => new Map(),
      stop: async () => null,
      reconcile: async () => [],
      installHooks: async () => null,
      starts,
      ...overrides,
    };
  }

  /** A held session s1 of an ad-hoc work item whose transcript holds `lines`, and a marker reading the test sets. */
  async function heldWith(lines: unknown[], typed_: { keyAt: number | null } = { keyAt: null }) {
    let now = T0;
    let observed: { state: 'running' | 'idle' | 'failed'; detail: string | null } = { state: 'running', detail: null };
    const codeMode = runner({
      markers: (sessions) => new Map(sessions.filter((session) => session.nativeSessionId !== null).map((session) => [session.nativeSessionId!, { at: now, observed }])),
    });
    const context = setup(config({ codeMode: true }), () => now, { codeMode });
    const typed: string[] = [];
    const guards: Array<() => string | null> = [];

    // The holder's last key from an attached terminal, which the server's own typing never sets.
    Object.assign(context.holder, { snapshot: async () => ({ data: '', cols: 80, rows: 24, rev: 1, keyAt: typed_.keyAt }) });
    await context.runtime.held.read();
    context.runtime.flow.setConversationReader({ read: () => {}, catchUp: () => null, continueAfterLimit: (sessionId, text, guard) => (typed.push(`${sessionId}: ${text}`), guards.push(guard), null) });
    context.runtime.flow.send({ type: 'adhoc', prompt: 'held', repoRoot: 'D:/git/widgets', start: true });
    await context.activity.settled();

    const session = context.store.sessions.activeSessions()[0]!;
    const dir = join(home, '.claude', 'projects', projectSlug(session.cwd));
    const path = join(dir, `${session.nativeSessionId}.jsonl`);

    mkdirSync(dir, { recursive: true });
    writeFileSync(path, lines.map((line) => JSON.stringify(line)).join('\n') + '\n');

    return {
      ...context,
      id: session.id,
      codeMode,
      typed,
      guards,
      key: (at: number | null) => (typed_.keyAt = at),
      append: (line: unknown) => writeFileSync(path, readFileSync(path, 'utf8') + JSON.stringify(line) + '\n'),
      observe: (state: typeof observed) => (observed = state),
      at: (time: number) => (now = time),
    };
  }

  it('reads the reset time from the transcript when the marker shows the failed turn, and keeps the work item running', async () => {
    const t = await heldWith([prompt, usage]);

    t.observe({ state: 'failed', detail: 'rate_limit' });
    readMarkersOf(t.runtime);
    expect(t.store.sessions.session(t.id)).toMatchObject({ state: 'failed', rateLimit: { kind: 'usage', resetsAt: RESET, exact: true, cli: false } });
    expect(t.store.work.workItem(1)?.status).toBe('running');
    t.runtime.stop();
  });

  it("finds Claude Code's own wait written after the turn's marker, and stops looking two minutes after the turn end", async () => {
    const t = await heldWith([prompt, grace]);

    t.observe({ state: 'idle', detail: null });
    readMarkersOf(t.runtime);
    expect(t.store.sessions.session(t.id)?.rateLimit).toMatchObject({ resetsAt: null, cli: false });
    expect(t.store.work.workItem(1)?.status).toBe('running');

    t.append(wait);
    t.at(T0 + 5_000);
    readMarkersOf(t.runtime);
    expect(t.store.sessions.session(t.id)?.rateLimit).toMatchObject({ cli: true });
    expect(t.store.sessions.session(t.id)?.rateLimit?.resetsAt).not.toBeNull();

    const before = t.store.sessions.session(t.id)?.rateLimit;

    t.append(usage);
    t.at(T0 + 121_000);
    readMarkersOf(t.runtime);
    expect(t.store.sessions.session(t.id)?.rateLimit).toEqual(before);
    t.runtime.stop();
  });

  it('types the continue text once the next attempt is due, and backs off after it', async () => {
    const t = await heldWith([prompt, usage, wait]);

    t.observe({ state: 'failed', detail: 'rate_limit' });
    readMarkersOf(t.runtime);
    expect(t.store.sessions.session(t.id)?.rateLimit?.nextAt).toBe(RESET + CLI_MARGIN_MS);

    t.at(RESET + CLI_MARGIN_MS - 1);
    await t.runtime.limits.run();
    expect(t.typed).toEqual([]);

    t.at(RESET + CLI_MARGIN_MS);
    await t.runtime.limits.run();
    expect(t.typed).toEqual([`${t.id}: Your usage limit has reset. Continue the task you were working on when the limit was reached; do not repeat work that is already complete.`]);
    expect(t.store.sessions.session(t.id)?.rateLimit).toMatchObject({ attempts: 1, attemptedAt: RESET + CLI_MARGIN_MS, nextAt: RESET + CLI_MARGIN_MS + 5 * 60_000 });
    expect(t.logs.filter((line) => line.includes('usage limit'))).toEqual([`session ${t.id} continued after its usage limit, attempt 1`]);

    await t.runtime.limits.run();
    expect(t.typed).toHaveLength(1);
    t.runtime.stop();
  });

  it('leaves the session to the operator who typed in its terminal during the wait', async () => {
    const t = await heldWith([prompt, usage], { keyAt: T0 + 60_000 });

    t.observe({ state: 'failed', detail: 'rate_limit' });
    readMarkersOf(t.runtime);
    t.at(RESET + 3_600_000);
    await t.runtime.limits.run();
    expect(t.typed).toEqual([]);
    expect(t.store.sessions.session(t.id)?.rateLimit ?? null).toBeNull();
    expect(t.store.work.workItem(1)).toMatchObject({ status: 'blocked', error: MESSAGES.limitSkipped });
    t.runtime.stop();
  });

  it('releases an idle Codex app-server thread an hour after its turn, but not one waiting on its usage limit (PRD R107)', async () => {
    let now = T0;
    const codexAppServer = runner();
    const context = setup(config({ provider: 'codex' }), () => now, { codexAppServer });

    context.runtime.flow.send({ type: 'adhoc', prompt: 'one', repoRoot: 'D:/git/widgets', start: true });
    context.runtime.flow.send({ type: 'adhoc', prompt: 'two', repoRoot: 'D:/git/widgets', start: true });
    await context.activity.settled();
    context.runtime.flow.send({ type: 'state-observed', sessionId: 's1', state: 'idle', detail: null });
    context.runtime.flow.send({ type: 'state-observed', sessionId: 's2', state: 'failed', detail: 'rate_limit', limit: { kind: 'usage', window: null, resetsAt: T0 + 7_200_000, exact: true, cli: false, message: null } });

    now = T0 + 3_600_000 - 1;
    context.runtime.wake();
    await context.activity.settled();
    expect(context.store.sessions.session('s1')?.state).toBe('idle');

    now = T0 + 3_600_000;
    context.runtime.wake();
    await context.activity.settled();
    expect(context.store.sessions.session('s1')).toMatchObject({ state: 'ended', released: true });
    expect(context.store.sessions.session('s2')).toMatchObject({ state: 'failed', released: false, releasing: false });
    context.runtime.stop();
  });

  it("reads a Codex thread due to continue after its limit only once the roster's read of it has answered, so an older answer never overwrites a newer one", async () => {
    let now = T0;
    let open = 0;
    let most = 0;
    const answers: Array<() => void> = [];
    const codexAppServer = runner({
      observe: async (sessions) => {
        open += 1;
        most = Math.max(most, open);
        await new Promise<void>((answer) => answers.push(answer));
        open -= 1;
        return { sessions: sessions.map((session) => ({ sessionId: session.id, state: 'failed' as const, detail: 'rate_limit' })) };
      },
    });
    const context = setup(config({ provider: 'codex' }), () => now, { codexAppServer });

    context.runtime.flow.send({ type: 'adhoc', prompt: 'one', repoRoot: 'D:/git/widgets', start: true });
    await context.activity.settled();
    context.runtime.flow.send({ type: 'state-observed', sessionId: 's1', state: 'failed', detail: 'rate_limit', limit: { kind: 'usage', window: null, resetsAt: T0 + 60_000, exact: true, cli: false, message: null } });
    now = T0 + 3_600_000;

    const roster = context.runtime.roster.read();
    const continued = context.runtime.limits.run();

    await vi.waitFor(() => expect(answers).toHaveLength(1));
    await new Promise((resolve) => setImmediate(resolve));
    expect(answers).toHaveLength(1);
    answers.shift()!();
    await vi.waitFor(() => expect(answers).toHaveLength(1));
    answers.shift()!();
    await Promise.all([roster, continued]);
    expect(most).toBe(1);
    context.runtime.stop();
  });

  it("passes a guard that refuses the typing once the session's limit or work item changed while it was queued", async () => {
    const t = await heldWith([prompt, usage, wait]);

    t.observe({ state: 'failed', detail: 'rate_limit' });
    readMarkersOf(t.runtime);
    t.at(RESET + CLI_MARGIN_MS);
    await t.runtime.limits.run();

    const [guard] = t.guards;

    // The attempt itself moved nextAt, so the queued typing's guard now refuses; so does a new turn.
    expect(guard!()).toBe('The session no longer waits on that usage limit.');
    t.store.sessions.updateSession(t.id, { state: 'running' });
    expect(guard!()).toBe('The session no longer waits on that usage limit.');
    t.runtime.stop();
  });

  it('skips an attempt whose work item stopped running, and a key typed after a refused attempt still leaves it to the operator', async () => {
    const t = await heldWith([prompt, usage]);

    t.observe({ state: 'failed', detail: 'rate_limit' });
    readMarkersOf(t.runtime);
    t.store.work.updateWorkItem(1, { status: 'blocked' });
    t.at(RESET + 3_600_000);
    await t.runtime.limits.run();
    expect(t.typed).toEqual([]);

    t.store.work.updateWorkItem(1, { status: 'running' });
    t.runtime.flow.send({ type: 'limit-attempt', sessionId: t.id, error: 'The session is busy.' });
    t.key(RESET + 3_600_000 + 30_000);
    t.at(RESET + 3_600_000 + BACKOFF_MS[0]!);
    await t.runtime.limits.run();
    expect(t.typed).toEqual([]);
    expect(t.store.work.workItem(1)).toMatchObject({ status: 'blocked', error: MESSAGES.limitSkipped });
    t.runtime.stop();
  });

  it('reads the limit when the roster settles the turn end before the marker pass does', async () => {
    const t = await heldWith([prompt, grace]);

    t.codeMode.observe = async (sessions) => ({ sessions: sessions.map((session) => ({ sessionId: session.id, state: 'idle' as const, detail: null })) });
    await t.runtime.roster.read();
    expect(t.store.sessions.session(t.id)).toMatchObject({ state: 'idle', rateLimit: { kind: 'usage' } });
    expect(t.store.work.workItem(1)?.status).toBe('running');
    t.runtime.stop();
  });

  it('reads once after a server start a turn end older than two minutes that has no limit yet', async () => {
    const t = await heldWith([prompt, grace]);

    t.store.sessions.updateSession(t.id, { state: 'idle', stateAt: T0 - 10 * 60_000, rateLimit: null });
    t.observe({ state: 'idle', detail: null });
    readMarkersOf(t.runtime);
    expect(t.store.sessions.session(t.id)?.rateLimit).toMatchObject({ kind: 'usage' });
    t.runtime.stop();
  });

  it('does not continue a session resumed under another launch, or one Switchboard does not hold', async () => {
    const t = await heldWith([prompt, usage]);

    t.observe({ state: 'failed', detail: 'rate_limit' });
    readMarkersOf(t.runtime);
    t.store.sessions.updateSession(t.id, { launchId: 'another' });
    t.at(RESET + 3_600_000);
    await t.runtime.limits.run();
    expect(t.typed).toEqual([]);

    t.store.sessions.updateSession(t.id, { launchId: t.store.sessions.session(t.id)!.rateLimit!.launchId, providerRecord: null });
    await t.runtime.limits.run();
    expect(t.typed).toEqual([]);
    t.runtime.stop();
  });
});

describe('stop through a provider registered at run time (PRD R40, R120)', () => {
  const session = (provider: string): Session => ({ id: 's9', workItemId: 1, kind: 'task', provider, cwd: 'D:/git/widgets', state: 'running', stateAt: T0, stateDetail: null, outcome: null, outcomeDetail: null, startedAt: T0, endedAt: null, released: false, releasing: false, question: null, reports: [], retiredIds: [], nativeSessionId: 'acme-native', shortId: 'acme-7' });

  /** A provider no shared code knows, whose stop target carries its own data, which only its own stop reads. */
  function acme(h: ReturnType<typeof setup>, stop: (action: StopAction) => StopFailure | null) {
    const stops: StopAction[] = [];

    h.runtime.providers.add('acme', {
      ...h.runtime.providers.get('claude')!,
      label: 'Acme',
      stopTarget: (one) => ({ sessionId: one.id, provider: 'acme', shortId: one.shortId, data: { daemon: 'acme-daemon', job: 7 } }),
      stop: async (action, settle) => {
        stops.push(action);
        await settle(stop(action));
      },
    });

    return stops;
  }

  it("stops a deleted session by the provider's own stop target, which carries the data its stop reads", async () => {
    const h = setup(config(), () => T0, { codeMode: fakeRunner() });
    const stops = acme(h, () => null);

    h.runtime.flow.send({ type: 'adhoc', prompt: 'acme work', repoRoot: 'D:/git/widgets', start: false });
    h.store.sessions.insertSession(session('acme'));
    expect(h.runtime.flow.send({ type: 'delete', workItemId: 1 }).refused).toBeNull();
    await h.activity.settled();

    expect(stops).toEqual([{ type: 'stop-session', sessionId: 's9', provider: 'acme', shortId: 'acme-7', reason: 'operator', data: { daemon: 'acme-daemon', job: 7 } }]);
    expect(h.store.work.workItem(1)).toBeNull();
    h.runtime.stop();
  });

  it("shows a failed stop on the work item, and a Stop of a session whose provider is not registered as failed", async () => {
    const h = setup(config(), () => T0, { codeMode: fakeRunner() });

    acme(h, () => ({ error: 'The acme daemon did not answer.' }));
    h.runtime.flow.send({ type: 'adhoc', prompt: 'acme work', repoRoot: 'D:/git/widgets', start: false });
    h.store.sessions.insertSession(session('acme'));
    expect(h.runtime.flow.send({ type: 'stop', workItemId: 1 }).refused).toBeNull();
    await h.activity.settled();
    expect(h.store.sessions.session('s9')).toMatchObject({ state: 'running' });
    expect(h.store.work.workItem(1)).toMatchObject({ error: 'Stop failed: The acme daemon did not answer.' });

    h.store.sessions.updateSession('s9', { provider: 'gone' });
    expect(h.runtime.flow.send({ type: 'stop', workItemId: 1 }).refused).toBeNull();
    await h.activity.settled();
    expect(h.store.sessions.session('s9')).toMatchObject({ state: 'running' });
    expect(h.store.work.workItem(1)).toMatchObject({ error: 'Stop failed: gone is not a provider.' });
    h.runtime.stop();
  });
});
