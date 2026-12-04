import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { CLAUDE_INSTRUCTIONS, ExternalSessionRunner, conversationRules, markerState, projectSlug, readMarkers, rosterState } from '@switchboard/claude';
import type { RosterEntry } from '@switchboard/claude';
import { AppServer, AppServerRunner, CODEX_INSTRUCTIONS, RetiredExecRunner } from '@switchboard/codex';
import type { Json } from '@switchboard/codex';
import type { Exec, ExecResult } from '@switchboard/claude';
import { BACKOFF_MS, CLI_MARGIN_MS, CONTINUE_TEXT, CONVERSATION_RETENTION, DEFAULT_SETTINGS, MESSAGES, parsePlaybook, QUESTION_CARD, sessionViewOf, Store } from '@switchboard/core';
import { recordPath } from '@switchboard/holder';
import type { SessionEntry } from '@switchboard/holder';
import { NotWritten } from '@switchboard/conversation';
import { markOf } from '@switchboard/core/group';
import type { ContextResult, CopyRelation, Playbook, PolledTicket, PollResult, Session, SessionRunner, Settings, Source, StartAction, StopAction, StopFailure, Ticket } from '@switchboard/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Config } from '../settings/config.js';
import type { HolderConnection } from '../sessions/holder.js';
import { ConversationService } from '../conversation/conversation.js';
import { PageScopes } from '../access/pageScopes.js';
import { BUILT_IN_PROVIDERS, questionCardOpen, REPORT_CHECK_MS, RECHECK_MS, repoKeysOf, Runtime, SESSION_RELAUNCHED, triageText, WAKE_MS } from '../runtime.js';
import type { RuntimeDeps } from '../runtime.js';
import { doneSince } from '../read-model/rows.js';
import { readModel } from '../read-model/readModel.js';
import { questionIndex, questionsSince, QUESTIONS_SINCE } from '../conversation/questions.js';
import { T0, home, playbook, claudeCopy, claudeRunner, writeMarker, PLAYBOOKS, config, ok, fail, FakeSource, issue, deferred, FakeCodex, setup, resume, resumedElsewhere, fakeRunner, readMarkersOf } from './runtimeFixtures.js';
import { PROVIDERS } from './helpers.js';
import { CodexConversationAdapter } from '../conversation/codexConversation.js';
import { ServerRestart } from '../lifecycle/restart.js';
import { LINK_KINDS } from './linkKinds.js';
import { WORK_ACTIONS } from './workActions.js';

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
    runtime.send({ type: 'retry', workItemId: 1 });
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

    expect(runtime.send({ type: 'start', workItemId: 1, playbook: 'dev:other' }).refused).toBeNull();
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
    env.runtime.send({ type: 'mark-done', workItemId: 1 });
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

describe('forks (PRD R78)', () => {
  const FORK = { nativeSessionId: '9e8d7c6b-0000', shortId: '9e8d7c6b' };

  /** A Claude runner whose roster and transcript answers the test sets, reading the markers the test writes. */
  function forking() {
    const real = claudeRunner();
    const state = {
      reads: 0,
      listed: true,
      forks: [] as { sessionId: string; nativeSessionId: string; shortId: string; state: 'running' | 'idle'; detail: null; held: boolean }[],
      relation: 'unrelated' as 'newer' | 'older' | 'unrelated',
      forkOf: null as Session | null,
    };
    const runner: SessionRunner = Object.assign(Object.create(real) as SessionRunner, {
      start: async () => ({ shortId: 'abc12345', nativeSessionId: 'native-1' }),
      stop: async () => null,
      observe: async (sessions: Session[]) => {
        state.reads += 1;
        return { sessions: state.listed ? sessions.filter((session) => session.state !== 'ended').map((session) => ({ sessionId: session.id, state: 'idle' as const, detail: null })) : [], forks: state.forks };
      },
      relation: () => state.relation,
      forkOf: () => state.forkOf,
    });

    return { runner, state };
  }

  /** A session Switchboard does not hold, which Claude's roster follows, as a registered one is (PRD R81), whose turn ended. */
  async function released() {
    const fake = forking();
    const setUp = setup(config(), () => T0, { claude: fake.runner, codeMode: fake.runner });

    setUp.runtime.send({ type: 'adhoc', prompt: 'test', repoRoot: 'D:/git/widgets', start: true });
    await setUp.activity.settled();
    // Registered, so its process is the operator's and already released (PRD R81).
    setUp.store.sessions.updateSession('s1', { codeMode: false, launchId: null, released: true });
    // The turn ends.
    await setUp.runtime.readRoster();
    await setUp.activity.settled();
    fake.state.listed = false;
    expect(setUp.store.sessions.session('s1')).toMatchObject({ nativeSessionId: 'native-1', released: true, releasing: false });

    return { ...setUp, ...fake };
  }

  it("sends the runner's forks with the roster, and the flow continues the session as the fork", async () => {
    const { runtime, store, state } = await released();

    state.forks = [{ sessionId: 's1', ...FORK, state: 'running', detail: null, held: false }];
    await runtime.readRoster();
    expect(store.sessions.session('s1')).toMatchObject({ ...FORK, retiredIds: ['native-1'], state: 'running' });
    runtime.stop();
  });

  it("reads the roster when an unknown copy's marker changes in a session's project directory", async () => {
    const { runtime, state } = await released();
    const reads = async () => {
      readMarkersOf(runtime);
      await new Promise((done) => setImmediate(done));
      return state.reads;
    };
    const before = state.reads;

    writeMarker(FORK, { at: 1, cwd: 'd:\\git\\widgets' });
    expect(await reads()).toBe(before + 1);
    expect(await reads()).toBe(before + 1);
    writeMarker(FORK, { at: 2, cwd: 'd:\\git\\widgets' });
    expect(await reads()).toBe(before + 2);
    writeMarker({ nativeSessionId: 'other' }, { at: 1, cwd: 'D:/git/other' });
    writeMarker({ nativeSessionId: 'old' }, { at: 1 });
    expect(await reads()).toBe(before + 2);
    runtime.stop();
  });

  it('refuses a report from a retired copy, records one from a newer fork and reads the roster, and records one from an unrelated copy', async () => {
    const { runtime, store, state } = await released();
    const before = state.reads;

    state.relation = 'older';
    expect(await runtime.report({ sessionId: 's1', kind: 'stage', stage: 'Planning' }, claudeCopy('old-copy'))).toEqual({ refused: 'Session old-copy was replaced by fork abc12345, so the report was not recorded.' });
    expect(store.conversations.workItemState(1)).toBeNull();

    state.relation = 'newer';
    expect(await runtime.report({ sessionId: 's1', kind: 'stage', stage: 'Planning' }, claudeCopy('new-copy'))).toEqual({ refused: null });
    expect(state.reads).toBe(before + 1);

    state.relation = 'unrelated';
    expect(await runtime.report({ sessionId: 's1', kind: 'stage', stage: 'Testing' }, claudeCopy('other'))).toEqual({ refused: null });
    // The current copy, or a report without a copy, is not resolved.
    state.relation = 'older';
    expect(await runtime.report({ sessionId: 's1', kind: 'stage', stage: 'Testing' }, claudeCopy('native-1'))).toEqual({ refused: null });
    expect(await runtime.report({ sessionId: 's1', kind: 'stage', stage: 'Testing' })).toEqual({ refused: null });
    runtime.stop();
  });

  it('refuses a report from the copy a fork retired while its worktree check ran', async () => {
    const { runtime, store, state, cli } = await released();
    const gate = deferred();
    const entered = deferred();

    cli.gitGate = gate.promise;
    cli.gitEntered = entered.resolve;
    const report = runtime.report({ sessionId: 's1', kind: 'worktree', path: 'D:/git/widgets-wt/7-fix' }, claudeCopy('native-1'));
    await entered.promise;
    state.forks = [{ sessionId: 's1', ...FORK, state: 'running', detail: null, held: false }];
    state.relation = 'older';
    await runtime.readRoster();
    gate.resolve();

    expect(await report).toEqual({ refused: 'Session native-1 was replaced by fork 9e8d7c6b, so the report was not recorded.' });
    expect(store.work.worktreeFor(1)).toBeNull();
    runtime.stop();
  });

  it('refuses a done report from the copy a fork retired while the assignment read ran', async () => {
    const fake = forking();
    const { runtime, activity, store, source } = setup(config(), () => T0, { claude: fake.runner, codeMode: fake.runner });
    source.result = { tickets: [issue('8')] };
    await runtime.sources.poll('github');
    await activity.settled();
    store.sessions.updateSession('s1', { codeMode: false, launchId: null });
    await runtime.readRoster();
    await activity.settled();
    fake.state.listed = false;
    const gate = deferred();

    source.gate = gate.promise;
    const report = runtime.report({ sessionId: 's1', kind: 'done' }, claudeCopy('native-1'));
    await new Promise((done) => setImmediate(done));
    fake.state.forks = [{ sessionId: 's1', ...FORK, state: 'running', detail: null, held: false }];
    fake.state.relation = 'older';
    await runtime.readRoster();
    gate.resolve();

    expect(await report).toEqual({ refused: 'Session native-1 was replaced by fork 9e8d7c6b, so the report was not recorded.' });
    expect(store.sessions.session('s1')).toMatchObject({ ...FORK, outcome: null });
    expect(store.work.workItem(1)?.status).toBe('running');
    runtime.stop();
  });

  it("authorizes a Codex caller by Codex's rules, ignoring the Claude copy it inherited, which Claude's rules refuse", async () => {
    const { runtime, store, state } = await released();

    state.relation = 'older';
    expect(await runtime.report({ sessionId: 's1', kind: 'stage', stage: 'Planning' }, claudeCopy('inherited'))).toEqual({ refused: 'Session inherite was replaced by fork abc12345, so the report was not recorded.' });
    store.sessions.updateSession('s1', { provider: 'codex' });
    expect(await runtime.report({ sessionId: 's1', kind: 'stage', stage: 'Testing' }, claudeCopy('inherited'))).toEqual({ refused: null });
    expect(store.conversations.workItemState(1)?.headline).toBe('Testing');
    runtime.stop();
  });

  it('restores the contract of a session to a newer fork that compacts before it is adopted', async () => {
    const { runtime, store, state } = await released();

    expect(runtime.contract(FORK.nativeSessionId)).toBeNull();
    state.forkOf = store.sessions.session('s1');
    expect(runtime.contract(FORK.nativeSessionId)).toContain('report stage s1');
    runtime.stop();
  });

  it('names the copy a stop targeted in its result', async () => {
    const { runtime, activity, store } = await released();
    const send = vi.spyOn(runtime, 'send');

    store.sessions.updateSession('s1', { state: 'idle', released: false });
    runtime.send({ type: 'stop', workItemId: 1 });
    await activity.settled();
    expect(send).toHaveBeenCalledWith({ type: 'stop-succeeded', sessionId: 's1', reason: 'operator', shortId: 'abc12345' });
    runtime.stop();
  });
});

describe('registered sessions (PRD R81)', () => {
  const NATIVE = '9273f594-1111-4222-8333-444455556666';

  /** A Claude runner whose roster lists `live` and whose transcripts relate a native ID to a session by `relation`. */
  function registering(live: Awaited<ReturnType<NonNullable<SessionRunner['live']>>>, relation: (native: string) => CopyRelation = () => 'unrelated') {
    const real = claudeRunner();

    return Object.assign(Object.create(real) as SessionRunner, { live: async () => live, relation });
  }

  it('registers a live session in its directory and answers its key and contract, which the compaction hook also gets', async () => {
    const { runtime, store } = setup(config(), () => T0, { claude: registering({ shortId: '9273f594', cwd: 'D:/git/widgets' }) });

    const result = await runtime.register(claudeCopy(NATIVE), 'Fix the badge');

    expect(result).toEqual({ key: 'adhoc 1', already: false, contract: expect.stringMatching(/^Report to Switchboard with these commands:\n- node ".*server\.js" report stage s1 /) });
    expect(runtime.contract(NATIVE)).toBe((result as { contract: string }).contract);
    expect(store.sessions.session('s1')).toMatchObject({ nativeSessionId: NATIVE, shortId: '9273f594', cwd: 'D:/git/widgets', released: true, external: true });
    expect(runtime.snapshot().workItems).toMatchObject([{ status: 'running', ticket: { title: 'Fix the badge', repoRoot: 'D:/git/widgets' } }]);

    // Its hook's marker in the Switchboard folder gives its state.
    writeMarker({ nativeSessionId: NATIVE }, { event: 'Stop', at: 1, backgroundTasks: 0 });
    readMarkersOf(runtime);
    expect(store.sessions.session('s1')?.state).toBe('idle');
  });

  it('refuses a session the roster does not list, a failed roster read, and a newer, older or retired copy of a Switchboard session, and answers a second registration again', async () => {
    const unlisted = setup(config(), () => T0, { claude: registering(null) });
    expect(await unlisted.runtime.register(claudeCopy(NATIVE), 'x')).toEqual({ refused: `Claude does not list session ${NATIVE} as running.` });

    const failed = setup(config(), () => T0, { claude: registering({ error: 'claude agents timed out' }) });
    expect(await failed.runtime.register(claudeCopy(NATIVE), 'x')).toEqual({ refused: 'claude agents timed out' });

    const copies: Record<string, CopyRelation> = { 'newer-copy': 'newer', 'older-copy': 'older' };
    const { runtime, store } = setup(config(), () => T0, { claude: registering({ shortId: '9273f594', cwd: 'D:/git/widgets' }, (native) => copies[native] ?? 'unrelated') });

    const first = await runtime.register(claudeCopy(NATIVE), 'First');
    expect(await runtime.register(claudeCopy(NATIVE), 'Again')).toEqual({ ...first, already: true });

    for (const copy of ['newer-copy', 'older-copy']) {
      expect(await runtime.register(claudeCopy(copy), 'Copy')).toEqual({ refused: 'This session is a copy of adhoc 1, which Switchboard continues in its latest copy.' });
    }

    store.sessions.updateSession('s1', { retiredIds: ['retired-copy'] });
    expect(await runtime.register(claudeCopy('retired-copy'), 'Copy')).toEqual({ refused: 'This session is a copy of adhoc 1, which Switchboard continues in its latest copy.' });
    expect(store.work.tickets('adhoc')).toHaveLength(1);
    expect(unlisted.store.work.tickets('adhoc')).toEqual([]);
  });

  it('answers the same key and contract to a retry sent while the first registration still reads the roster', async () => {
    const reads: Array<() => void> = [];
    const claude = Object.assign(registering(null), {
      live: () => new Promise<{ shortId: string; cwd: string }>((done) => reads.push(() => done({ shortId: '9273f594', cwd: 'D:/git/widgets' }))),
    });
    const { runtime, store } = setup(config(), () => T0, { claude });

    const first = runtime.register(claudeCopy(NATIVE), 'First');
    const retry = runtime.register(claudeCopy(NATIVE), 'First');
    expect(reads).toHaveLength(2);
    reads[0]!();
    const answered = await first;
    reads[1]!();

    expect(answered).toMatchObject({ key: 'adhoc 1', already: false });
    expect(await retry).toEqual({ ...answered, already: true });
    expect(store.work.tickets('adhoc')).toHaveLength(1);
  });

  it('registers once when the roster reads of a registration, its retry and a related copy answer together', async () => {
    const reads: Array<() => void> = [];
    const claude = Object.assign(registering(null, (native) => (native === 'newer-copy' ? 'newer' : 'unrelated')), {
      live: (native: string) => new Promise<{ shortId: string; cwd: string }>((done) => reads.push(() => done({ shortId: native.slice(0, 8), cwd: 'D:/git/widgets' }))),
    });
    const { runtime, store } = setup(config(), () => T0, { claude });

    const first = runtime.register(claudeCopy(NATIVE), 'First');
    const retry = runtime.register(claudeCopy(NATIVE), 'First');
    const copy = runtime.register(claudeCopy('newer-copy'), 'Copy');
    reads.forEach((read) => read());
    const [answered, again, refused] = await Promise.all([first, retry, copy]);

    expect(answered).toMatchObject({ key: 'adhoc 1', already: false });
    expect(again).toEqual({ ...answered, already: true });
    expect(refused).toEqual({ refused: 'This session is a copy of adhoc 1, which Switchboard continues in its latest copy.' });
    expect(store.work.tickets('adhoc')).toHaveLength(1);
  });

  it("answers a retry whose own roster read fails once the first registered, and refuses a copy related to a session registered during its read", async () => {
    const reads: Array<(live: { shortId: string; cwd: string } | { error: string }) => void> = [];
    const related: Record<string, CopyRelation> = {};
    const claude = Object.assign(registering(null, (native) => related[native] ?? 'unrelated'), {
      live: () => new Promise<{ shortId: string; cwd: string } | { error: string }>((done) => reads.push(done)),
    });
    const { runtime, store } = setup(config(), () => T0, { claude });

    const first = runtime.register(claudeCopy(NATIVE), 'First');
    const retry = runtime.register(claudeCopy(NATIVE), 'First');
    const copy = runtime.register(claudeCopy('newer-copy'), 'Copy');
    expect(reads).toHaveLength(3);
    reads[0]!({ shortId: '9273f594', cwd: 'D:/git/widgets' });
    const answered = await first;
    related['newer-copy'] = 'newer';
    reads[1]!({ error: 'claude agents timed out' });
    reads[2]!({ shortId: 'newer-co', cwd: 'D:/git/widgets' });

    expect(await retry).toEqual({ ...answered, already: true });
    expect(await copy).toEqual({ refused: 'This session is a copy of adhoc 1, which Switchboard continues in its latest copy.' });
    expect(store.work.tickets('adhoc')).toHaveLength(1);
  });
});

describe('ticket reports (PRD R83)', () => {
  const NATIVE = '9273f594-1111-4222-8333-444455556666';
  const URL = 'https://github.com/o/r/issues/115';
  const found = (open = true) => ({ ticket: { sourceKey: '115', ref: '#115', number: '115', repo: '', title: 'Snapshot wrapper', url: URL, open } });

  async function registered() {
    const real = claudeRunner();
    // `old-copy` is a copy a fork retired, and so is the registered copy once a fork named `fork-copy` continues it (PRD R78).
    const claude = Object.assign(Object.create(real) as SessionRunner, {
      live: async () => ({ shortId: '9273f594', cwd: 'D:/git/widgets' }),
      relation: (native: string, session: Session): CopyRelation => (native === 'old-copy' || (native === NATIVE && session.nativeSessionId === 'fork-copy') ? 'older' : 'unrelated'),
    });
    const harness = setup(config(), () => T0, { claude });

    await harness.runtime.register(claudeCopy(NATIVE), 'Explore snapshots');

    return harness;
  }

  it('asks each enabled source until one has the issue on its board, refuses when none has, and treats a failed read as a refusal (PRD R83)', async () => {
    const real = claudeRunner();
    const claude = Object.assign(Object.create(real) as SessionRunner, { live: async () => ({ shortId: '9273f594', cwd: 'D:/git/widgets' }), relation: (): CopyRelation => 'unrelated' });
    const cfg = config();
    cfg.settings.sources['personal'] = { ...cfg.settings.sources['github']! };
    const personal = new FakeSource();
    const { runtime, source, store } = setup(cfg, () => T0, { claude }, undefined, { personal });
    await runtime.register(claudeCopy(NATIVE), 'Explore snapshots');
    const asked: string[] = [];
    source.ticketAt = async () => (asked.push('github'), null);
    personal.ticketAt = async () => (asked.push('personal'), { ticket: { ...found().ticket, sourceKey: 'o/r#115', ref: 'o/r#115', repo: 'o/r' } });

    expect(await runtime.ticket('s1', URL, null, claudeCopy(NATIVE))).toMatchObject({ key: 'personal o/r#115' });
    expect(asked).toEqual(['github', 'personal']);
    expect(store.work.ticket(1)).toMatchObject({ source: 'personal', sourceKey: 'o/r#115', repo: 'o/r' });

    personal.ticketAt = async () => null;
    expect(await runtime.ticket('s1', 'https://github.com/o/r/issues/9', null, claudeCopy(NATIVE))).toEqual({ refused: 'No enabled source has https://github.com/o/r/issues/9 on its board.' });

    // The owner of a stored issue answers for it; while it is off, no other source may store the issue again.
    expect(runtime.sources.setEnabled('personal', false)).toBeNull();
    source.ticketAt = async () => found();
    expect(await runtime.ticket('s1', URL.toUpperCase().replace('HTTPS://GITHUB.COM', 'https://github.com'), null, claudeCopy(NATIVE))).toEqual({ refused: `${URL.toUpperCase().replace('HTTPS://GITHUB.COM', 'https://github.com')} belongs to personal, which is off. Turn it on in the header.` });
    expect(await runtime.handled('s1', URL, null, claudeCopy(NATIVE))).toEqual({ refused: `${URL} belongs to personal, which is off. Turn it on in the header.` });
    expect(runtime.sources.setEnabled('personal', true)).toBeNull();
    source.ticketAt = async () => ({ error: 'offline' });
    expect(await runtime.ticket('s1', 'https://github.com/o/r/issues/9', null, claudeCopy(NATIVE))).toEqual({ refused: 'offline' });
    // Its hook's marker in the Switchboard folder gives its state.
    writeMarker({ nativeSessionId: NATIVE }, { event: 'Stop', at: 1, backgroundTasks: 0 });
    readMarkersOf(runtime);
    expect(store.sessions.session('s1')?.state).toBe('idle');
  });

  it("moves a registered session's work item onto the issue and answers its key and the playbook's contract, again for a retry and after compaction", async () => {
    const { runtime, activity, source, store } = await registered();
    const urls: string[] = [];
    source.ticketAt = async (url) => {
      urls.push(url);
      return found();
    };

    const result = await runtime.ticket('s1', URL, 'dev:develop', claudeCopy(NATIVE));

    expect(result).toEqual({ key: 'github 115', contract: expect.stringMatching(/^Report to Switchboard with these commands:\n/) });
    const { contract } = result as { contract: string };
    expect(contract).toContain('report approval s1 ');
    expect(contract).not.toContain('report paste s1 ');
    expect(runtime.contract(NATIVE)).toBe(contract);
    expect(urls).toEqual([URL]);
    expect(store.work.ticket(1)).toMatchObject({ source: 'github', sourceKey: '115', number: '115', title: 'Snapshot wrapper', url: URL, assigned: false, adhocKey: '1' });
    expect(runtime.snapshot().workItems).toMatchObject([{ playbook: 'dev:develop', status: 'running', moved: true, ticket: { source: 'github', sourceKey: '115' } }]);
    expect(await runtime.ticket('s1', URL, 'dev:develop', claudeCopy(NATIVE))).toEqual(result);
    // Its hook's marker in the Switchboard folder gives its state.
    writeMarker({ nativeSessionId: NATIVE }, { event: 'Stop', at: 1, backgroundTasks: 0 });
    readMarkersOf(runtime);
    expect(store.sessions.session('s1')?.state).toBe('idle');

    // Once the work is done, the issue's return to scope makes a work item of its own, which was not moved.
    runtime.send({ type: 'mark-done', workItemId: 1 });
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

  it('refuses a URL no enabled source has, a closed issue, a failed or late lookup, an unknown session and a retired copy, and logs each refusal', async () => {
    const { runtime, source, store, late } = await registered();
    const refused = async (url = URL, native: string | null = NATIVE, sessionId = 's1') => ((await runtime.ticket(sessionId, url, null, native === null ? {} : claudeCopy(native))) as { refused: string }).refused;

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
    expect(await refused(URL, 'old-copy')).toBe('Session old-copy was replaced by fork 9273f594, so the report was not recorded.');
    // A roster read continues the session as a fork while the lookup runs.
    source.ticketAt = async () => {
      store.sessions.updateSession('s1', { nativeSessionId: 'fork-copy', shortId: 'f0f0f0f0' });
      return found();
    };
    expect(await refused()).toBe('Session 9273f594 was replaced by fork f0f0f0f0, so the report was not recorded.');
    store.sessions.updateSession('s1', { nativeSessionId: NATIVE, shortId: '9273f594' });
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
      [{ type: 'report', report: { kind: 'ticket', url: URL } }, 'Session old-copy was replaced by fork 9273f594, so the report was not recorded.'],
      [{ type: 'report', report: { kind: 'ticket', url: URL } }, 'Session 9273f594 was replaced by fork f0f0f0f0, so the report was not recorded.'],
      [{ type: 'report', report: { kind: 'ticket', url: URL } }, 'The github source changed during the lookup. Send the report again.'],
    ]);
  });
});


describe('Codex app-server resume (PRD R107)', () => {
  async function stopped(cfg = config({ provider: 'codex' })) {
    const h = setup(cfg);
    h.runtime.send({ type: 'adhoc', prompt: 'Do it', repoRoot: 'D:/repo', start: true });
    await h.activity.settled();
    const started = h.store.sessions.session('s1')!;
    expect(started).toMatchObject({ execution: 'app-server' });
    h.runtime.send({ type: 'stop-succeeded', sessionId: 's1', reason: 'operator' });
    expect(h.store.sessions.session('s1')).toMatchObject({ state: 'ended' });
    return { ...h, started };
  }

  it("gives a Codex session Codex's question report, contract paragraph and conversation rules (PRD R70)", async () => {
    const h = setup(config({ provider: 'codex' }));
    h.runtime.send({ type: 'adhoc', prompt: 'Do it', repoRoot: 'D:/repo', start: true });
    await h.activity.settled();
    const session = h.store.sessions.session('s1')!;
    const contract = h.runtime.contract(session.nativeSessionId!, 'resume')!;

    expect(session.reports).toContain('question');
    expect(contract).toContain(`\n\n${CODEX_INSTRUCTIONS.ask}\n\n## Conversation view`);
    expect(contract).toContain(`${CODEX_INSTRUCTIONS.rules.view}\n- Use a question card`);
    expect(contract).toContain(`${CODEX_INSTRUCTIONS.rules.ask}\n\n## Dictated messages`);
    expect(contract).not.toContain(CLAUDE_INSTRUCTIONS.ask);
    expect(contract).not.toContain(CLAUDE_INSTRUCTIONS.rules.ask);
    expect(h.runtime.codexAppServer.deps.instructions({ contract: 'C', cwd: session.cwd, workItemId: session.workItemId, provider: 'codex' } as StartAction)).toContain(CODEX_INSTRUCTIONS.rules.ask);
    h.runtime.stop(); h.store.close();
  });

  it('resumes an ended thread once with the start options, and holds it again under a new launch', async () => {
    const h = await stopped(config({ provider: 'codex', codex: { permissionMode: 'plan', model: 'gpt-test' } }));
    const resumes: Json[] = [];
    vi.spyOn(h.runtime.appServer, 'request').mockImplementation(async (method, params = {}) => {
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
    const configure = vi.spyOn(h.runtime.codexAppServer, 'configure').mockRejectedValueOnce(new Error('thread not found'));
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
    h.runtime.send({ type: 'adhoc', prompt: 'Do it', repoRoot: 'D:/repo', start: true });
    await h.activity.settled();
    await h.runtime.readRoster();
    expect(h.store.sessions.session('s1')).toMatchObject({ execution: 'app-server', state: 'idle' });

    unknown = true;
    during = () => h.store.sessions.updateSession('s1', { state: 'running', stateDetail: null });
    await h.runtime.readRoster();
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
    vi.spyOn(h.runtime.codexTerminals, 'end').mockResolvedValue();
    h.runtime.send({ type: 'adhoc', prompt: 'Do it', repoRoot: join(home, 'repo'), start: true });
    await h.activity.settled();
    h.runtime.send({ type: 'state-observed', sessionId: 's1', state: 'idle', detail: null });
    expect(h.store.sessions.session('s1')).toMatchObject({ execution: 'app-server', nativeSessionId: 's1-thread', state: 'idle' });

    // The release waits on its thread read while the roster read runs; the thread then started a turn, so the release is cancelled.
    const held = deferred();
    gate = held.promise;
    status = 'active';
    h.runtime.send({ type: 'idle-release', sessionId: 's1' });
    await vi.waitFor(() => expect(h.store.sessions.session('s1')).toMatchObject({ releasing: true }), { interval: 1 });
    await h.runtime.readRoster();
    expect(h.store.sessions.session('s1')).toMatchObject({ state: 'idle', endedAt: null });
    gate = null; held.resolve();
    await h.activity.settled();
    expect(h.store.sessions.session('s1')).toMatchObject({ state: 'idle', releasing: false, released: false, endedAt: null });

    status = 'idle';
    h.runtime.send({ type: 'idle-release', sessionId: 's1' });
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
    const codexAppServer = new AppServerRunner({ appServer, session: (id) => store!.sessions.session(id), sessions: () => store!.sessions.startedSessions(), sessionByNative: (id) => store!.sessions.sessionByNativeId(id), canRevive: () => true, created: () => {}, instructions: () => 'contract', state: (sessionId, state, detail) => { runtime!.send({ type: 'state-observed', sessionId, state, detail }); }, now: () => T0 });
    const h = setup(config({ provider: 'codex' }), () => T0, { codexAppServer });
    store = h.store;
    runtime = h.runtime;
    const service = new ConversationService({ providers: () => PROVIDERS, providerView: (session) => sessionViewOf(BUILT_IN_PROVIDERS, session),
      activity: h.activity,
      store: h.store,
      pageScopes: new PageScopes({ store: { workItem: (id) => h.store.work.workItem(id), ticket: (id) => h.store.work.ticket(id), sessionsFor: (workItemId) => h.store.sessions.sessionsFor(workItemId) }, windows: join(home, 'windows'), newKey: () => 'k' }),
      projectsDir: join(home, 'projects'),
      claudeConfig: join(home, '.claude.json'),
      screen: async () => null,
      input: { reserve: async () => ({ refused: 'unused' }), write: async () => ({ rev: 0 }), cannotType: () => null },
      hooks: () => true,
      now: () => T0,
      newId: () => 'n',
      log: () => {},
      adapters: (_changed, sink) => [new CodexConversationAdapter({ appServer, runner: codexAppServer, store: h.store, sink, now: () => T0, log: () => {}, requestsChanged: () => service.sessionsChanged() })],
    });
    h.runtime.setConversationReader({ read: (ids) => service.readNow(ids), catchUp: (id) => service.catchUp(id) });
    h.runtime.send({ type: 'adhoc', prompt: 'Do it', repoRoot: join(home, 'repo'), start: true });
    await h.activity.settled();
    deliver({ method: 'turn/started', params: { threadId: 's1-thread', turn: { id: 't1', status: 'inProgress' } } });
    const item = h.store.sessions.session('s1')!.workItemId;
    expect(h.store.sessions.session('s1')).toMatchObject({ execution: 'app-server', state: 'running' });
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
    await h.runtime.readRoster();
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

    await h.runtime.readRoster();
    await h.activity.settled();
    expect(h.store.sessions.session('s1')).toMatchObject({ state: 'idle', stateDetail: QUESTION_CARD });
    expect(h.store.conversations.latestReplies('s1', 10).map((reply) => reply.opening)).toEqual([question.text]);
    // The work item waits on the operator's answer: it stays running, its row is Blocked on you with the Answer a question mark, and the card's question is open.
    const waiting = () => {
      expect(h.store.work.workItem(h.item)?.status).toBe('running');
      const blocked = readModel(h.runtime.snapshot(), T0, 'W', LINK_KINDS, WORK_ACTIONS).groups.find((group) => group.key === 'blocked');
      expect(blocked?.rows.find((row) => row.workItemId === h.item)).toMatchObject({ mark: { kind: 'question', title: 'Answer a question' }, stripe: 'warning' });
      expect(questionCardOpen(h.store, 's1', questionsSince(h.store.pageState, T0))).toBe(true);
    };
    waiting();

    // A later roster read finds the turn already settled and changes nothing.
    await h.runtime.readRoster();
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

    h.runtime.send({ type: 'adhoc', prompt: 'Do it', repoRoot: 'D:/repo', start: true });
    await h.activity.settled();
    expect(h.store.sessions.session('s1')).toMatchObject({ execution: 'app-server', nativeSessionId: 's1-thread' });

    const ends = vi.spyOn(h.runtime.codexTerminals, 'end').mockResolvedValue();
    const ensures = vi.spyOn(h.runtime.codexTerminals, 'ensure').mockResolvedValue();

    return { ...h, ends, ensures };
  }

  it("ends the session's terminal after a Stop, and not after a Stop that failed", async () => {
    let failure: { error: string } | null = { error: 'Codex has not identified its running turn; try Stop session again.' };
    const h = await codexSession(async () => failure);

    h.store.sessions.updateSession('s1', { state: 'running' });
    h.runtime.send({ type: 'stop', workItemId: h.store.sessions.session('s1')!.workItemId, sessionId: 's1' });
    await h.activity.settled();
    expect(h.ends).not.toHaveBeenCalled();

    failure = null;
    h.runtime.send({ type: 'stop', workItemId: h.store.sessions.session('s1')!.workItemId, sessionId: 's1' });
    await h.activity.settled();
    expect(h.store.sessions.session('s1')).toMatchObject({ state: 'ended' });
    expect(h.ends).toHaveBeenCalledWith('s1');
    h.runtime.stop(); h.store.close();
  });

  it('ends it with an idle release, and keeps it when the thread started a turn and the release was cancelled', async () => {
    let cancel = true;
    const h = await codexSession(async () => (cancel ? { error: 'The Codex thread started a new turn; release was cancelled.', cancelled: true } : null));

    h.runtime.send({ type: 'state-observed', sessionId: 's1', state: 'idle', detail: null });
    h.runtime.send({ type: 'idle-release', sessionId: 's1' });
    await h.activity.settled();
    expect(h.store.sessions.session('s1')).toMatchObject({ releasing: false, released: false });
    expect(h.ends).not.toHaveBeenCalled();

    cancel = false;
    h.runtime.send({ type: 'state-observed', sessionId: 's1', state: 'idle', detail: null });
    h.runtime.send({ type: 'idle-release', sessionId: 's1' });
    await h.activity.settled();
    expect(h.store.sessions.session('s1')).toMatchObject({ state: 'ended', released: true });
    expect(h.ends).toHaveBeenCalledWith('s1');
    h.runtime.stop(); h.store.close();
  });

  it('ends it when its work item is deleted, even when the thread could not be left', async () => {
    const h = await codexSession(async () => ({ error: 'Codex operator failed: closed' }));

    h.runtime.send({ type: 'delete', workItemId: h.store.sessions.session('s1')!.workItemId });
    await h.activity.settled();
    expect(h.store.sessions.session('s1')).toBeNull();
    expect(h.ends).toHaveBeenCalledWith('s1');
    h.runtime.stop(); h.store.close();
  });

  it("starts the terminal before a console views it, and lets the console's keys reserve the session", async () => {
    const h = await codexSession();

    await expect(h.runtime.held.view('s1', { onSize: () => {}, onData: () => {}, onReplayed: () => {}, onExit: () => {}, onClose: () => {} })).rejects.toThrow();
    expect(h.ensures).toHaveBeenCalledWith('s1');

    const reservation = await h.runtime.reserveInput('s1', h.store.sessions.session('s1')!.launchId ?? null);

    expect('release' in reservation).toBe(true);
    h.runtime.stop(); h.store.close();
  });

  it("stops only the terminal of a Codex session through holder stop, so the thread's turn runs on", async () => {
    const codexAppServer: SessionRunner = {
      start: async (action) => ({ shortId: `${action.sessionId}-thread`, nativeSessionId: `${action.sessionId}-thread` }),
      observe: async (sessions) => ({ sessions: sessions.map((session) => ({ sessionId: session.id, state: 'running' as const, detail: null })) }),
      markers: () => new Map(),
      stop: vi.fn(async () => null),
      reconcile: async () => [],
      installHooks: async () => null,
    };
    const entries: SessionEntry[] = [{ session: 's1', label: 'l', pid: 900, cwd: 'D:/repo', startedAt: T0, lastInputAt: null, lastOutputAt: null, exitedAt: null, exitCode: null, clients: 0, memoryBytes: null }];
    const connection: HolderConnection = {
      welcome: { protocol: 1, build: 'b', pid: 4243 },
      compatible: true,
      spawn: async () => ({ session: 's', pid: 1 }),
      list: async () => entries,
      kill: async () => 0,
      screen: async () => ({ head: '', text: '' }),
      shutdown: async () => {},
      onClose: () => {},
      close: () => {},
    };

    mkdirSync(join(home, '.switchboard'), { recursive: true });
    writeFileSync(recordPath(join(home, '.switchboard')), JSON.stringify({ protocol: 1, build: 'b', port: 4100, token: 'holder-token', pid: 4243, startedAt: '2026-11-18T00:00:00.000Z' }));

    const h = setup(config({ provider: 'codex' }), () => T0, { codexAppServer }, new FakeCodex(), {}, { holder: { connect: async () => connection, lockHeld: async () => true } });

    h.runtime.send({ type: 'adhoc', prompt: 'Do it', repoRoot: 'D:/repo', start: true });
    await h.activity.settled();

    const ends = vi.spyOn(h.runtime.codexTerminals, 'end').mockResolvedValue();

    expect(await h.runtime.held.stop('s1')).toEqual({ stopped: 's1' });
    expect(ends).toHaveBeenCalledWith('s1');
    expect(codexAppServer.stop).not.toHaveBeenCalled();
    expect(h.store.sessions.session('s1')?.state).not.toBe('ended');
    h.runtime.stop(); h.store.close();
  });

  it("counts keys typed in the session's Codex terminal as use, so the idle release waits for them", async () => {
    let now = T0;
    const codexAppServer: SessionRunner = {
      start: async (action) => ({ shortId: `${action.sessionId}-thread`, nativeSessionId: `${action.sessionId}-thread` }),
      observe: async (sessions) => ({ sessions: sessions.map((session) => ({ sessionId: session.id, state: 'idle' as const, detail: null })) }),
      markers: () => new Map(),
      stop: async () => null,
      reconcile: async () => [],
      installHooks: async () => null,
    };
    const h = setup(config({ provider: 'codex' }), () => now, { codexAppServer });

    h.runtime.send({ type: 'adhoc', prompt: 'Do it', repoRoot: 'D:/repo', start: true });
    await h.activity.settled();
    h.runtime.send({ type: 'state-observed', sessionId: 's1', state: 'idle', detail: null });
    vi.spyOn(h.runtime.codexTerminals, 'end').mockResolvedValue();
    const entries: SessionEntry[] = [{ session: 's1', label: 'l', pid: 900, cwd: 'D:/repo', startedAt: T0, lastInputAt: null, lastOutputAt: null, exitedAt: null, exitCode: null, clients: 0, memoryBytes: null }];
    const reads = { count: 0 };
    const typedAt = { at: T0 + 30 * 60_000 };

    // The holder's fresh list, read before a release, holds a key typed after the cached one.
    (h.runtime.held as unknown as { entries: SessionEntry[] }).entries = entries;
    h.runtime.held.read = async () => {
      reads.count++;
      (h.runtime.held as unknown as { entries: SessionEntry[] }).entries = [{ ...entries[0]!, lastInputAt: typedAt.at }];
    };

    now = T0 + 3_600_000;
    h.runtime.wake();
    await h.activity.settled();
    expect(reads.count).toBe(1);
    expect(h.store.sessions.session('s1')).toMatchObject({ state: 'idle', released: false });

    now = T0 + 90 * 60_000;
    h.runtime.wake();
    await h.activity.settled();
    expect(h.store.sessions.session('s1')).toMatchObject({ state: 'ended', released: true });
    h.runtime.stop(); h.store.close();
  });

  it('ends again at the next holder read a Codex terminal still held for an ended session, and leaves a live session\'s alone, and at the next minute one a deleted session left', async () => {
    const codexAppServer: SessionRunner = {
      start: async (action) => ({ shortId: `${action.sessionId}-thread`, nativeSessionId: `${action.sessionId}-thread` }),
      observe: async (sessions) => ({ sessions: sessions.map((session) => ({ sessionId: session.id, state: 'running' as const, detail: null })) }),
      markers: () => new Map(),
      stop: async () => null,
      reconcile: async () => [],
      installHooks: async () => null,
    };
    const live = (session: string): SessionEntry => ({ session, label: 'l', pid: 900, cwd: 'D:/repo', startedAt: T0, lastInputAt: null, lastOutputAt: null, exitedAt: null, exitCode: null, clients: 0, memoryBytes: null });
    const connection: HolderConnection = {
      welcome: { protocol: 1, build: 'b', pid: 4243 },
      compatible: true,
      spawn: async () => ({ session: 's', pid: 1 }),
      list: async () => [live('s1'), live('s2'), live('s9')],
      kill: async () => 0,
      screen: async () => ({ head: '', text: '' }),
      shutdown: async () => {},
      onClose: () => {},
      close: () => {},
    };

    mkdirSync(join(home, '.switchboard'), { recursive: true });
    writeFileSync(recordPath(join(home, '.switchboard')), JSON.stringify({ protocol: 1, build: 'b', port: 4100, token: 'holder-token', pid: 4243, startedAt: '2026-11-18T00:00:00.000Z' }));

    const h = setup(config({ provider: 'codex', concurrency: 3 }), () => T0, { codexAppServer }, new FakeCodex(), {}, { holder: { connect: async () => connection, lockHeld: async () => true } });

    h.runtime.send({ type: 'adhoc', prompt: 'one', repoRoot: 'D:/repo', start: true });
    h.runtime.send({ type: 'adhoc', prompt: 'two', repoRoot: 'D:/repo', start: true });
    await h.activity.settled();

    const ends = vi.spyOn(h.runtime.codexTerminals, 'end').mockResolvedValue();

    h.store.sessions.updateSession('s1', { state: 'ended', released: true });
    // A release still running, as one a stopped server left, is left to the release, which a new turn can cancel.
    h.store.sessions.updateSession('s2', { releasing: true });
    await h.runtime.held.list();
    await h.activity.settled();
    expect(ends.mock.calls).toEqual([['s1']]);

    // A terminal whose end failed after Delete removed its session is ended again at the minute timer; a holder read leaves it, and another held
    // entry with no session, alone.
    h.store.deleteWorkItem(h.store.sessions.session('s2')!.workItemId);
    vi.spyOn(h.runtime.codexTerminals, 'unended').mockReturnValue(['s2']);
    ends.mockClear();
    h.store.sessions.updateSession('s1', { state: 'idle', released: false });
    await h.runtime.held.list();
    await h.activity.settled();
    expect(ends.mock.calls).toEqual([]);
    h.runtime.wake();
    await h.activity.settled();
    expect(ends.mock.calls).toEqual([['s2']]);
    h.runtime.stop(); h.store.close();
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
        return { shortId: `${action.sessionId}-short`, nativeSessionId: `${action.sessionId}-native`, ...(action.fields?.codeMode === true ? { launchId: `${action.sessionId}-launch` } : {}) };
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
      markers: (sessions) => new Map(sessions.filter((session) => session.nativeSessionId !== null).map((session) => [session.nativeSessionId!, { at: now, observed, recheck: false }])),
    });
    const context = setup(config({ codeMode: true }), () => now, { codeMode });
    const typed: string[] = [];
    const guards: Array<() => string | null> = [];

    // The holder's last key from an attached terminal, which the server's own typing never sets.
    Object.assign(context.holder, { welcome: { ...context.holder.welcome, features: ['snapshot'] }, snapshot: async () => ({ data: '', cols: 80, rows: 24, rev: 1, keyAt: typed_.keyAt }) });
    await context.runtime.held.read();
    context.runtime.setConversationReader({ read: () => {}, catchUp: () => null, continueAfterLimit: (sessionId, text, guard) => (typed.push(`${sessionId}: ${text}`), guards.push(guard), null) });
    context.runtime.send({ type: 'adhoc', prompt: 'held', repoRoot: 'D:/git/widgets', start: true });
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
    await t.runtime.continueLimited();
    expect(t.typed).toEqual([]);

    t.at(RESET + CLI_MARGIN_MS);
    await t.runtime.continueLimited();
    expect(t.typed).toEqual([`${t.id}: ${CONTINUE_TEXT}`]);
    expect(t.store.sessions.session(t.id)?.rateLimit).toMatchObject({ attempts: 1, attemptedAt: RESET + CLI_MARGIN_MS, nextAt: RESET + CLI_MARGIN_MS + 5 * 60_000 });
    expect(t.logs.filter((line) => line.includes('usage limit'))).toEqual([`session ${t.id} continued after its usage limit, attempt 1`]);

    await t.runtime.continueLimited();
    expect(t.typed).toHaveLength(1);
    t.runtime.stop();
  });

  it('leaves the session to the operator who typed in its terminal during the wait', async () => {
    const t = await heldWith([prompt, usage], { keyAt: T0 + 60_000 });

    t.observe({ state: 'failed', detail: 'rate_limit' });
    readMarkersOf(t.runtime);
    t.at(RESET + 3_600_000);
    await t.runtime.continueLimited();
    expect(t.typed).toEqual([]);
    expect(t.store.sessions.session(t.id)?.rateLimit ?? null).toBeNull();
    expect(t.store.work.workItem(1)).toMatchObject({ status: 'blocked', error: MESSAGES.limitSkipped });
    t.runtime.stop();
  });

  it('releases an idle Codex app-server thread an hour after its turn, but not one waiting on its usage limit (PRD R107)', async () => {
    let now = T0;
    const codexAppServer = runner();
    const context = setup(config({ provider: 'codex' }), () => now, { codexAppServer });

    context.runtime.send({ type: 'adhoc', prompt: 'one', repoRoot: 'D:/git/widgets', start: true });
    context.runtime.send({ type: 'adhoc', prompt: 'two', repoRoot: 'D:/git/widgets', start: true });
    await context.activity.settled();
    context.runtime.send({ type: 'state-observed', sessionId: 's1', state: 'idle', detail: null });
    context.runtime.send({ type: 'state-observed', sessionId: 's2', state: 'failed', detail: 'rate_limit', limit: { kind: 'usage', window: null, resetsAt: T0 + 7_200_000, exact: true, cli: false, message: null } });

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

    context.runtime.send({ type: 'adhoc', prompt: 'one', repoRoot: 'D:/git/widgets', start: true });
    await context.activity.settled();
    context.runtime.send({ type: 'state-observed', sessionId: 's1', state: 'failed', detail: 'rate_limit', limit: { kind: 'usage', window: null, resetsAt: T0 + 60_000, exact: true, cli: false, message: null } });
    now = T0 + 3_600_000;

    const roster = context.runtime.readRoster();
    const continued = context.runtime.continueLimited();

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
    await t.runtime.continueLimited();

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
    await t.runtime.continueLimited();
    expect(t.typed).toEqual([]);

    t.store.work.updateWorkItem(1, { status: 'running' });
    t.runtime.send({ type: 'limit-attempt', sessionId: t.id, error: 'The session is busy.' });
    t.key(RESET + 3_600_000 + 30_000);
    t.at(RESET + 3_600_000 + BACKOFF_MS[0]!);
    await t.runtime.continueLimited();
    expect(t.typed).toEqual([]);
    expect(t.store.work.workItem(1)).toMatchObject({ status: 'blocked', error: MESSAGES.limitSkipped });
    t.runtime.stop();
  });

  it('reads the limit when the roster settles the turn end before the marker pass does', async () => {
    const t = await heldWith([prompt, grace]);

    t.codeMode.observe = async (sessions) => ({ sessions: sessions.map((session) => ({ sessionId: session.id, state: 'idle' as const, detail: null })) });
    await (t.runtime as unknown as { readRoster(): Promise<void> }).readRoster();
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

  it('does not continue a session resumed under another launch, or a background one', async () => {
    const t = await heldWith([prompt, usage]);

    t.observe({ state: 'failed', detail: 'rate_limit' });
    readMarkersOf(t.runtime);
    t.store.sessions.updateSession(t.id, { launchId: 'another' });
    t.at(RESET + 3_600_000);
    await t.runtime.continueLimited();
    expect(t.typed).toEqual([]);

    t.store.sessions.updateSession(t.id, { launchId: t.store.sessions.session(t.id)!.rateLimit!.launchId, codeMode: false });
    await t.runtime.continueLimited();
    expect(t.typed).toEqual([]);
    t.runtime.stop();
  });
});

describe('stop through a provider registered at run time (PRD R40, R120)', () => {
  const session = (provider: string): Session => ({ id: 's9', workItemId: 1, kind: 'task', provider, cwd: 'D:/git/widgets', state: 'running', stateAt: T0, stateDetail: null, outcome: null, outcomeDetail: null, startedAt: T0, endedAt: null, released: false, releasing: false, question: null, reports: [], retiredIds: [], external: false, nativeSessionId: 'acme-native', shortId: 'acme-7' });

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
    const h = setup(config(), () => T0, { claude: fakeRunner() });
    const stops = acme(h, () => null);

    h.runtime.send({ type: 'adhoc', prompt: 'acme work', repoRoot: 'D:/git/widgets', start: false });
    h.store.sessions.insertSession(session('acme'));
    expect(h.runtime.send({ type: 'delete', workItemId: 1 }).refused).toBeNull();
    await h.activity.settled();

    expect(stops).toEqual([{ type: 'stop-session', sessionId: 's9', provider: 'acme', shortId: 'acme-7', reason: 'operator', data: { daemon: 'acme-daemon', job: 7 } }]);
    expect(h.store.work.workItem(1)).toBeNull();
    h.runtime.stop();
  });

  it("shows a failed stop on the work item, and a Stop of a session whose provider is not registered as failed", async () => {
    const h = setup(config(), () => T0, { claude: fakeRunner() });

    acme(h, () => ({ error: 'The acme daemon did not answer.' }));
    h.runtime.send({ type: 'adhoc', prompt: 'acme work', repoRoot: 'D:/git/widgets', start: false });
    h.store.sessions.insertSession(session('acme'));
    expect(h.runtime.send({ type: 'stop', workItemId: 1 }).refused).toBeNull();
    await h.activity.settled();
    expect(h.store.sessions.session('s9')).toMatchObject({ state: 'running' });
    expect(h.store.work.workItem(1)).toMatchObject({ error: 'Stop failed: The acme daemon did not answer.' });

    h.store.sessions.updateSession('s9', { provider: 'gone' });
    expect(h.runtime.send({ type: 'stop', workItemId: 1 }).refused).toBeNull();
    await h.activity.settled();
    expect(h.store.sessions.session('s9')).toMatchObject({ state: 'running' });
    expect(h.store.work.workItem(1)).toMatchObject({ error: 'Stop failed: gone is not a provider.' });
    h.runtime.stop();
  });
});
