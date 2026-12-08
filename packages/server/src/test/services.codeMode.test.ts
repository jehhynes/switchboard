import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { CODE_MODE_IDLE_MS, INPUT_SETTLE_MS, conversationRules, markerState, projectSlug, readMarkers, heldRecord } from '@switchboard/claude';
import type { RosterEntry, Exec, ExecResult } from '@switchboard/claude';
import { BACKOFF_MS, CLI_MARGIN_MS } from '@switchboard/domain/transitions/limit';
import { CONVERSATION_RETENTION } from '@switchboard/domain/conversation/conversation';
import { launchOptions } from '@switchboard/domain/transitions/sessionStart';
import { MESSAGES } from '@switchboard/core/transitions/flow';
import { Store } from '@switchboard/core/db/store';
import { parsePlaybook } from '@switchboard/domain/settings/playbook';
import { QUESTION_CARD, markOf } from '@switchboard/domain/list/group';
import { sessionViewOf } from '@switchboard/domain/providers/provider';
import { recordPath } from '@switchboard/holder';
import type { SessionEntry } from '@switchboard/holder';
import { NotWritten } from '@switchboard/domain/providers/sessionWrites';
import type { ContextResult, PolledTicket, PollResult, Source } from '@switchboard/domain/contract/source';
import type { MarkerReading, SessionRunner, StartAction } from '@switchboard/domain/contract/provider';
import type { Playbook } from '@switchboard/domain/settings/playbook';
import type { Session, Ticket } from '@switchboard/domain/model';
import type { Settings } from '@switchboard/domain/settings/settings';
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
import { BUILT_IN_PROVIDERS } from './providers.js';
import type { ServiceParts } from '../root.js';
import { doneSince } from '../read-model/rows.js';
import { readModel } from '../read-model/readModel.js';
import { questionIndex } from '../conversation/questions.js';
import { useServicesHome, T0, home, claudeCopy, config, fail, issue, deferred, setup, fakeRunner, twoSessions, transcriptSession, sessionOwner, readMarkersOf } from './servicesFixtures.js';
import { busyWith } from './helpers.js';
import { ServerRestart } from '../lifecycle/restart.js';
import { migrated } from './migrated.js';
import { threadRecord } from '@switchboard/codex';

useServicesHome();

describe('Code Mode sessions (PRD R93-R95)', () => {
  /** A read that cannot tell s1's state but finds it idle past the limit, which tries its deferred end again (PRD R95). */
  const idleUnread: SessionRunner['observe'] = async () => ({ sessions: [], idle: ['s1'], unobserved: ['s1'] });

  it('finishes the start check when the launch marker never arrives', async () => {
    const { services, activity, store, holder } = setup(config({ codeMode: true }));
    const spawn = holder.spawn.bind(holder);

    vi.spyOn(holder, 'spawn').mockImplementation(async (request) => {
      const result = await spawn(request);
      rmSync(join(home, '.switchboard', 'activity'), { recursive: true, force: true });
      return result;
    });
    try {
      services.flow.send({ type: 'adhoc', prompt: 'held', repoRoot: 'D:/git/widgets', start: true });
      await activity.settled();
      expect(store.sessions.session('s1')).toMatchObject({ state: 'waiting', stateDetail: 'start-prompt' });
    } finally {
      services.stop();
      store.close();
    }
  });

  it('fails the start of a session stored with a provider that is not registered, by name, without running another provider', async () => {
    const codeMode = fakeRunner();
    const { services, store } = setup(config(), () => T0, { codeMode });

    services.flow.send({ type: 'adhoc', prompt: 'held', repoRoot: 'D:/git/widgets', start: false });
    store.sessions.insertSession({ id: 's9', workItemId: 1, kind: 'task', provider: 'gemini', cwd: 'D:/git/widgets', state: 'starting', stateAt: T0, stateDetail: null, outcome: null, outcomeDetail: null, startedAt: T0, endedAt: null, released: false, releasing: false, question: null, reports: [], retiredIds: [], nativeSessionId: null, shortId: null });
    await services.flow.run({ type: 'start-session', sessionId: 's9', workItemId: 1, kind: 'task', provider: 'gemini', cwd: 'D:/git/widgets', prompt: 'p', contract: 'c', name: 'n', permissionMode: 'auto', model: null });

    expect(codeMode.starts).toEqual([]);
    expect(JSON.stringify(store.sessions.session('s9'))).toContain('The session could not start: gemini is not a provider.');
    services.stop();
  });

  it('starts a Code Mode session with the Code Mode runner and records its launch', async () => {
    const codeMode = fakeRunner();
    const { services, store } = setup(config(), () => T0, { codeMode });

    services.flow.send({ type: 'adhoc', prompt: 'held', repoRoot: 'D:/git/widgets', start: false });
    const session = { id: 's9', workItemId: 1, kind: 'task' as const, provider: 'claude' as const, cwd: 'D:/git/widgets', state: 'starting' as const, stateAt: T0, stateDetail: null, outcome: null, outcomeDetail: null, startedAt: T0, endedAt: null, released: false, releasing: false, question: null, reports: [], retiredIds: [], nativeSessionId: null, shortId: null, providerRecord: heldRecord(true), launchId: null };

    store.sessions.insertSession(session);
    await services.flow.run({ type: 'start-session', sessionId: 's9', workItemId: 1, kind: 'task', provider: 'claude', cwd: 'D:/git/widgets', prompt: 'p', contract: 'c', name: 'n', permissionMode: 'auto', model: null, providerRecord: heldRecord(true) });

    expect(codeMode.starts).toEqual(['s9']);
    expect(store.sessions.session('s9')).toMatchObject({ state: 'running', nativeSessionId: 's9-native', launchId: 's9-launch' });
    services.stop();
  });

  it('starts new Claude sessions with the Code Mode runner while sessions.codeMode is on, with the IDs stored before the start', async () => {
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
    const seen: { action: StartAction; stored: Session | null }[] = [];
    const codeMode = fakeRunner();
    const context = setup(config({ codeMode: true }), () => T0, { codeMode });

    codeMode.start = async (action) => {
      seen.push({ action, stored: context.store.sessions.session(action.sessionId) });
      return { shortId: action.nativeSessionId!.slice(0, 8), nativeSessionId: action.nativeSessionId!, launchId: action.launchId! };
    };
    context.services.flow.send({ type: 'adhoc', prompt: 'held', repoRoot: 'D:/git/widgets', start: true });
    await context.activity.settled();

    expect(seen).toHaveLength(1);
    const [{ action, stored }] = seen as [(typeof seen)[number]];
    expect(action).toMatchObject({ provider: 'claude', providerRecord: heldRecord(true), nativeSessionId: expect.stringMatching(UUID), launchId: expect.stringMatching(UUID) });
    expect(action.nativeSessionId).not.toBe(action.launchId);
    expect(stored).toMatchObject({ state: 'starting', providerRecord: heldRecord(true), nativeSessionId: action.nativeSessionId, launchId: action.launchId });
    expect(context.store.sessions.session(action.sessionId)).toMatchObject({ state: 'running', shortId: action.nativeSessionId!.slice(0, 8) });
    context.services.stop();
  });

  it('defers a held turn end until a conversation read only asynchronously is in, and drops it for a newer state (PRD R103)', async () => {
    const codeMode = fakeRunner();
    const { services, activity, store } = setup(config({ codeMode: true }), () => T0, { codeMode });

    services.flow.send({ type: 'adhoc', prompt: 'held', repoRoot: 'D:/git/widgets', start: true });
    await activity.settled();
    const id = store.sessions.activeSessions()[0]!.id;
    let release = (): void => {};
    let held = true;
    services.flow.setConversationReader({
      read: () => {},
      catchUp: () => (held ? new Promise<void>((resolve) => { release = () => { held = false; resolve(); }; }) : null),
    });

    services.flow.send({ type: 'state-observed', sessionId: id, state: 'idle', detail: null });
    expect(store.sessions.session(id)?.state).toBe('running');
    store.conversations.addReply({ id: 'r1', sessionId: id, workItemId: 1, at: T0, kind: 'reply', answers: null, opening: '1. Which?\n   - A) One\n   - B) Two', source: 'transcript', replaces: null, rewrittenBy: null, withdrawn: false, transcriptUuid: 'r1' });
    release();
    await activity.settled();
    expect(store.sessions.session(id)).toMatchObject({ state: 'idle', stateDetail: QUESTION_CARD });
    expect(store.work.workItem(1)?.status).toBe('running');

    // A held idle marker that a newer state overtook is dropped.
    held = true;
    services.flow.send({ type: 'state-observed', sessionId: id, state: 'running', detail: null });
    services.flow.send({ type: 'state-observed', sessionId: id, state: 'idle', detail: null });
    const deferredRelease = release;
    held = false;
    services.flow.send({ type: 'state-observed', sessionId: id, state: 'waiting', detail: null });
    deferredRelease();
    await activity.settled();
    expect(store.sessions.session(id)?.state).toBe('waiting');
    services.stop();
  });

  it("settles each held session of a roster read once its own read is in, and drops one whose next turn started meanwhile (PRD R103)", async () => {
    const { services, activity, store } = setup(config({ codeMode: true }), () => T0, { codeMode: fakeRunner() });

    services.flow.send({ type: 'adhoc', prompt: 'first', repoRoot: 'D:/git/widgets', start: true });
    services.flow.send({ type: 'adhoc', prompt: 'second', repoRoot: 'D:/git/widgets', start: true });
    await activity.settled();
    const [first, second] = store.sessions.activeSessions().map((session) => session.id) as [string, string];
    const release = new Map<string, () => void>();
    services.flow.setConversationReader({ read: () => {}, catchUp: (id) => new Promise<void>((resolve) => void release.set(id, resolve)) });
    const turn = () => new Promise((resolve) => setImmediate(resolve));

    services.flow.send({ type: 'roster', sessions: [first, second].map((sessionId) => ({ sessionId, state: 'idle' as const, detail: null })), checked: [first, second] });
    expect([...release.keys()]).toEqual([first, second]);
    expect([first, second].map((id) => store.sessions.session(id)?.state)).toEqual(['running', 'running']);

    // The second session's read is in while the first one's still waits.
    release.get(second)!();
    await turn();
    expect([first, second].map((id) => store.sessions.session(id)?.state)).toEqual(['running', 'idle']);

    // The first session's next turn starts before its read is in, which leaves its stored state as it was.
    services.flow.send({ type: 'state-observed', sessionId: first, state: 'running', detail: null });
    release.get(first)!();
    await activity.settled();
    expect([first, second].map((id) => store.sessions.session(id)?.state)).toEqual(['running', 'idle']);
    services.stop();
  });

  it('forgets the state a marker or roster entry showed for a session once it ends, keeping a live one', async () => {
    const { services, activity, store } = setup(config({ codeMode: true }), () => T0, { codeMode: fakeRunner() });

    services.flow.send({ type: 'adhoc', prompt: 'first', repoRoot: 'D:/git/widgets', start: true });
    services.flow.send({ type: 'adhoc', prompt: 'second', repoRoot: 'D:/git/widgets', start: true });
    await activity.settled();
    const [first, second] = store.sessions.activeSessions().map((session) => session.id) as [string, string];
    // What the services holds per session for its held turn ends; read directly, since nothing outside the services shows it.
    const observed = (services.flow as unknown as { observed: Map<string, unknown> }).observed;

    services.flow.send({ type: 'state-observed', sessionId: first, state: 'running', detail: null });
    services.flow.send({ type: 'roster', sessions: [{ sessionId: second, state: 'running', detail: null }], checked: [second] });
    expect([...observed.keys()].sort()).toEqual([first, second].sort());

    // The first session's process is gone from the roster, which ends it.
    services.flow.send({ type: 'roster', sessions: [{ sessionId: second, state: 'running', detail: null }], checked: [first, second] });
    await activity.settled();
    expect(store.sessions.session(first)?.state).toBe('ended');
    expect([...observed.keys()]).toEqual([second]);

    // A marker the ended session's process left behind is not kept either.
    services.flow.send({ type: 'state-observed', sessionId: first, state: 'idle', detail: null });
    expect([...observed.keys()]).toEqual([second]);
    services.stop();
  });

  it.each([false, true])('drops a deferred turn end after shutdown, including a rejected read (%s)', async (reject) => {
    const { services, activity, store, logs } = setup(config({ codeMode: true }), () => T0, { codeMode: fakeRunner() });
    services.flow.send({ type: 'adhoc', prompt: 'held', repoRoot: 'D:/git/widgets', start: true });
    await activity.settled();
    const id = store.sessions.activeSessions()[0]!.id;
    let finish = (): void => {};
    services.flow.setConversationReader({
      read: () => {},
      catchUp: () => new Promise<void>((resolve, fail) => { finish = () => reject ? fail(new Error('disconnected')) : resolve(); }),
    });
    services.flow.send({ type: 'state-observed', sessionId: id, state: 'idle', detail: null });
    services.stop();
    store.close();
    logs.length = 0;
    finish();
    await activity.settled();
    expect(logs).toEqual([]);
  });

  it('keeps a question open across more replies than one page and an unrelated message, until it is answered or withdrawn (PRD R103)', () => {
    const store = migrated.open();
    sessionOwner(store);
    const reply = (id: string, opening: string, at: number, kind: 'reply' | 'aside' = 'reply') => store.conversations.addReply({ id, sessionId: 's1', workItemId: 1, at, kind, answers: null, opening, source: 'transcript', replaces: null, rewrittenBy: null, withdrawn: false, transcriptUuid: id });
    const message = (id: string, text: string, at: number, answers: Array<{ replyId: string; slug: string; letters: string[]; other: string; via: 'card' | 'typed' | 'voice' }> | null = []) =>
      store.conversations.addMessage({ id, sessionId: 's1', workItemId: 1, at, origin: 'typed', text, transcriptUuid: id, provisional: false, withdrawn: false, delivery: 'sent', error: null, opId: null, pastedAt: null, answers });

    message('m1', 'Go', T0);
    reply('card', '1. Which port? {#port-choice}\n   - A) One\n   - B) Two\n2. Keep the route? {#keep-route}\n   - A) Yes\n   - B) No', T0 + 1);
    for (let index = 0; index < 150; index++) reply(`r${index}`, `Step ${index}.`, T0 + 2 + index, 'aside');
    expect(questionCardOpen(store, 's1')).toBe(true);

    // A message that answers nothing, and a reply with text, leave both open; a status never asks.
    message('m2', 'Hold off on the route for now.', T0 + 200);
    reply('later', 'Working on the rest.', T0 + 201);
    expect(questionCardOpen(store, 's1')).toBe(true);

    // A stored answer settles one; a withdraw line the other.
    message('m3', '[answers]\n- port-choice: Which port? → A) One', T0 + 300, [{ replyId: 'card', slug: 'port-choice', letters: ['A'], other: '', via: 'card' }]);
    expect(questionCardOpen(store, 's1')).toBe(true);
    reply('done', 'Dropping that.\n[withdraw: keep-route]', T0 + 301);
    expect(questionCardOpen(store, 's1')).toBe(false);

    // A question the operator dismissed no longer counts.
    reply('again', '1. Which colour? {#colour-choice}\n   - A) Red\n   - B) Blue', T0 + 400);
    expect(questionCardOpen(store, 's1')).toBe(true);
    store.conversations.addDismissal('s1', 'again', 'colour-choice', T0 + 401);
    expect(questionCardOpen(store, 's1')).toBe(false);
    store.close();
  });

  it('keeps an unanswered question past the conversation\'s retention and a restart, until it is answered (PRD R103)', () => {
    const file = join(home, 'carry.db');

    migrated.write(file);

    let store = Store.open(file);
    sessionOwner(store);
    let at = T0;
    const reply = (id: string, opening: string, kind: 'reply' | 'aside' = 'reply') =>
      store.conversations.addReply({ id, sessionId: 's1', workItemId: 1, at: ++at, kind, answers: null, opening, source: 'transcript', replaces: null, rewrittenBy: null, withdrawn: false, transcriptUuid: id });
    const answer = (id: string, delivery: 'open' | 'not-sent') =>
      store.conversations.addMessage({ id, sessionId: 's1', workItemId: 1, at: ++at, origin: 'typed', text: '[answers]', transcriptUuid: null, provisional: true, withdrawn: false, delivery, error: null, opId: null, pastedAt: null, answers: [{ replyId: 'card', slug: 'port-choice', letters: ['A'], other: '', via: 'card' }] });
    // In one transaction, so the file store does not sync each of hundreds of writes to disk.
    const asides = (count: number) =>
      store.transaction(() => {
        for (let index = 0; index < count; index++) reply(`a${at}`, 'Step.', 'aside');
      });

    questionIndex(store);
    reply('card', '1. Which port? {#port-choice}\n   - A) One\n   - B) Two\n2. Keep the route? {#keep-route}\n   - A) Yes\n   - B) No');
    store.conversations.addDismissal('s1', 'card', 'keep-route', ++at, 'card');
    asides(CONVERSATION_RETENTION + 20);
    expect(store.conversations.reply('card')).toBeNull();
    expect(questionCardOpen(store, 's1')).toBe(true);
    // The dismissal is kept too, so the next answer message still tells the session.
    expect([...questionIndex(store).ledger('s1').questions.values()].map((one) => [one.key, one.state])).toEqual([
      ['reply:card#port-choice', 'open'],
      ['reply:card#keep-route', 'dismissed'],
    ]);

    store.close();
    store = Store.open(file);
    expect(questionCardOpen(store, 's1')).toBe(true);
    // An answer that was not sent leaves it open; one on its way settles it while later items arrive, and once its transcript line is read and
    // retention deletes it too, it stays settled.
    answer('failed', 'not-sent');
    expect(questionCardOpen(store, 's1')).toBe(true);
    answer('sent', 'open');
    expect(questionCardOpen(store, 's1')).toBe(false);
    asides(20);
    expect(questionCardOpen(store, 's1')).toBe(false);
    store.conversations.updateMessage('sent', { provisional: false, delivery: 'sent', transcriptUuid: 'sent' });
    store.conversations.placeLast('sent');
    expect(questionCardOpen(store, 's1')).toBe(false);
    asides(CONVERSATION_RETENTION);
    expect(store.conversations.message('sent')).toBeNull();
    expect(questionCardOpen(store, 's1')).toBe(false);
    expect((store.conversations.questionCarry('s1') as Array<{ key: string }>).map((one) => one.key)).toEqual(['reply:card#keep-route']);
    store.close();
  });

  it('ends a wait on questions when the operator dismisses the last one outside a turn (PRD R103)', async () => {
    const codeMode = fakeRunner();
    const { services, activity, store } = setup(config({ codeMode: true }), () => T0, { codeMode });

    services.flow.send({ type: 'adhoc', prompt: 'held', repoRoot: 'D:/git/widgets', start: true });
    await activity.settled();
    const id = store.sessions.activeSessions()[0]!.id;

    services.flow.setConversationReader({ read: () => {}, catchUp: () => null });
    store.conversations.addReply({ id: 'r1', sessionId: id, workItemId: 1, at: T0 + 10, kind: 'reply', answers: null, opening: '1. Which? {#which-port}\n   - A) One\n   - B) Two', source: 'transcript', replaces: null, rewrittenBy: null, withdrawn: false, transcriptUuid: 'r1' });
    services.flow.send({ type: 'state-observed', sessionId: id, state: 'idle', detail: null });
    await activity.settled();
    expect(store.sessions.session(id)).toMatchObject({ state: 'idle', stateDetail: QUESTION_CARD });

    // Nothing settled yet: the wait stays.
    services.flow.questionsSettled(id);
    expect(store.sessions.session(id)).toMatchObject({ state: 'idle', stateDetail: QUESTION_CARD });
    store.conversations.addDismissal(id, 'r1', 'which-port', T0 + 20);
    services.flow.questionsSettled(id);
    await activity.settled();
    expect(store.sessions.session(id)).toMatchObject({ state: 'idle', stateDetail: null });
    services.stop();
  });

  it('reads the conversation before a held turn ends, so a question card written last keeps its work item waiting on the answer (PRD R103)', async () => {
    const codeMode = fakeRunner();
    const context = setup(config({ codeMode: true }), () => T0, { codeMode });
    const { services, activity, store } = context;
    const reads: string[][] = [];

    services.flow.send({ type: 'adhoc', prompt: 'held', repoRoot: 'D:/git/widgets', start: true });
    await activity.settled();
    const session = store.sessions.activeSessions()[0]!;
    const reply = (id: string, opening: string) => store.conversations.addReply({ id, sessionId: session.id, workItemId: 1, at: T0, kind: 'reply', answers: null, opening, source: 'transcript', replaces: null, rewrittenBy: null, withdrawn: false, transcriptUuid: id });

    store.conversations.addMessage({ id: 'm1', sessionId: session.id, workItemId: 1, at: T0, origin: 'terminal', text: 'Start', transcriptUuid: 'm1', provisional: false, withdrawn: false, delivery: null, error: null, opId: null, pastedAt: null });
    // The card reaches the store only through the read the turn's end asks for, as a transcript line read between polls does.
    services.flow.setConversationReader({
      read: (ids) => {
        reads.push([...ids]);
        reply('r1', 'Before I go on:\n\n1. Which port?\n   - A) 8765\n   - B) 8799');
      },
      catchUp: () => null,
    });
    services.flow.send({ type: 'state-observed', sessionId: session.id, state: 'idle', detail: null });

    expect(reads).toEqual([[session.id]]);
    expect(store.sessions.session(session.id)).toMatchObject({ state: 'idle', stateDetail: QUESTION_CARD });
    expect(store.work.workItem(1)?.status).toBe('running');
    expect(markOf({ ...store.work.workItem(1)!, sessions: store.sessions.sessionsFor(1).map((one) => ({ ...one, view: sessionViewOf(BUILT_IN_PROVIDERS, one) })), triage: null, approvalSends: false })).toBe('question');

    // The marker keeps reading idle while the card waits; that is no change to send again.
    codeMode.markers = () => new Map([[session.nativeSessionId!, { at: 1, observed: { state: 'idle' as const, detail: null } }]]);
    const sent = vi.spyOn(services.flow, 'send');
    readMarkersOf(services);
    expect(sent).not.toHaveBeenCalled();
    // A session already idle needs no read before the flow decides.
    services.flow.send({ type: 'roster', sessions: [{ sessionId: session.id, state: 'idle', detail: null }] });
    expect(reads).toHaveLength(1);

    // Once a message answers the card, the next idle reading settles the turn as before: this prompt offers done, so it blocks.
    store.conversations.addMessage({ id: 'm2', sessionId: session.id, workItemId: 1, at: T0 + 1, origin: 'terminal', text: '1A', transcriptUuid: 'm2', provisional: false, withdrawn: false, delivery: null, error: null, opId: null, pastedAt: null });
    services.flow.send({ type: 'roster', sessions: [{ sessionId: session.id, state: 'idle', detail: null }] });
    expect(store.sessions.session(session.id)?.stateDetail).toBeNull();
    expect(store.work.workItem(1)?.status).toBe('blocked');
    services.stop();
  });


  it("holds a Code Mode turn end until the transcript's turn end is written, so a question card written last keeps its work item running (PRD R103)", async () => {
    const { services, activity, store, service, session, sleeps, lines, append } = await transcriptSession();

    services.flow.send({ type: 'state-observed', sessionId: session.id, state: 'idle', detail: null });
    expect(store.sessions.session(session.id)?.state).toBe('running');
    append(lines.question, lines.hooks, lines.duration);
    await activity.settled();

    expect(sleeps.length).toBeGreaterThan(0);
    expect(store.sessions.session(session.id)).toMatchObject({ state: 'idle', stateDetail: QUESTION_CARD });
    expect(store.work.workItem(1)?.status).toBe('running');
    expect(markOf({ ...store.work.workItem(1)!, sessions: store.sessions.sessionsFor(1).map((one) => ({ ...one, view: sessionViewOf(BUILT_IN_PROVIDERS, one) })), triage: null, approvalSends: false })).toBe('question');

    // The next turn end, its lines already written, is decided at once.
    append(lines.prompt.replace('u1', 'u2'), lines.question.replace('a1', 'a2'), lines.hooks.replace('s1', 's3'));
    services.flow.send({ type: 'state-observed', sessionId: session.id, state: 'running', detail: null });
    const waited = sleeps.length;
    services.flow.send({ type: 'state-observed', sessionId: session.id, state: 'idle', detail: null });
    expect(store.sessions.session(session.id)).toMatchObject({ state: 'idle', stateDetail: QUESTION_CARD });
    expect(sleeps.length).toBe(waited);
    services.stop();
    service.stop();
  });

  it('applies a Code Mode turn end after about 2 s when the transcript never shows the turn ending (PRD R103)', async () => {
    const { services, activity, store, service, session, sleeps, lines, append } = await transcriptSession();

    services.flow.send({ type: 'state-observed', sessionId: session.id, state: 'idle', detail: null });
    append(lines.question);
    expect(store.sessions.session(session.id)?.state).toBe('running');
    await activity.settled();

    expect(sleeps).toEqual(Array.from({ length: 40 }, () => 50));
    expect(store.sessions.session(session.id)).toMatchObject({ state: 'idle', stateDetail: QUESTION_CARD });
    expect(store.work.workItem(1)?.status).toBe('running');
    services.stop();
    service.stop();
  });

  it('puts off a restart onto a new build while a turn end waits for its conversation read, and restarts once the read ends (PRD R116)', async () => {
    const { services, activity, store, service, session, lines, append } = await transcriptSession();
    const logs: string[] = [];
    const calls: string[] = [];
    const restart = new ServerRestart({
      build: 'b1',
      installed: () => 'b2',
      pause: () => activity.pause(),
      successor: async () => (calls.push('successor'), { pid: 42, cancel: () => calls.push('cancel'), exited: Promise.resolve() }),
      handOver: async () => void calls.push('handOver'),
      log: (line) => logs.push(line),
    });

    services.flow.send({ type: 'state-observed', sessionId: session.id, state: 'idle', detail: null });
    await restart.check();
    expect(calls).toEqual([]);
    expect(logs).toEqual(['server: restart onto build b2 waits: conversations are being read']);

    append(lines.question, lines.hooks, lines.duration);
    await activity.settled();
    expect(store.sessions.session(session.id)).toMatchObject({ state: 'idle', stateDetail: QUESTION_CARD });
    await restart.check();
    expect(calls).toEqual(['successor', 'handOver']);
    services.stop();
    await service.stop();
  });

  it('starts no conversation read for a turn end while the server is paused, so none outlives the stopping server\'s store', async () => {
    const { services, activity, store, service, session, sleeps } = await transcriptSession();

    activity.pause();
    services.flow.send({ type: 'state-observed', sessionId: session.id, state: 'idle', detail: null });
    // A read that started would have waited for its first retry at once, then read the store after the server closed it.
    expect(sleeps).toEqual([]);
    expect(busyWith(activity)).toEqual([]);
    expect(store.sessions.session(session.id)?.state).toBe('running');
    services.stop();
    await service.stop();
  });

  it('settles a turn end the paused server dropped at the next marker scan once the handover fails, so the work item leaves running (PRD R116)', async () => {
    let marker: MarkerReading | null = null;
    const { services, activity, store, service, session, lines, append } = await transcriptSession({ markers: () => new Map(marker === null ? [] : [[session.nativeSessionId!, marker]]) });
    const logs: string[] = [];
    const restart = new ServerRestart({
      build: 'b1',
      installed: () => 'b2',
      pause: () => activity.pause(),
      successor: async () => ({ pid: 42, cancel: () => undefined, exited: Promise.resolve() }),
      // The Stop hook writes the idle marker while the server is paused for the handover, before the transcript holds the turn's end, and the
      // handover then fails before this server let go of anything.
      handOver: async () => {
        append(JSON.stringify({ type: 'assistant', uuid: 'a1', timestamp: new Date(T0).toISOString(), message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] } }));
        marker = { at: T0, observed: { state: 'idle', detail: null } };
        readMarkersOf(services);
        return { error: 'the handover file could not be written' };
      },
      log: (line) => logs.push(line),
    });

    await restart.check();
    await activity.settled();
    expect(logs).toContain('server: restart failed: the handover file could not be written; this server keeps running');
    // The paused server dropped the turn end.
    expect(store.sessions.session(session.id)?.state).toBe('running');

    append(lines.hooks, lines.duration);
    readMarkersOf(services);
    await activity.settled();
    expect(store.sessions.session(session.id)?.state).toBe('idle');
    expect(store.work.workItem(session.workItemId)?.status).not.toBe('running');
    services.stop();
    await service.stop();
  });

  it('gives a Code Mode session the conversation rules after a resume and with its contract after a compaction', async () => {
    const codeMode = fakeRunner();
    const context = setup(config({ codeMode: true }), () => T0, { codeMode });

    codeMode.start = async (action) => ({ shortId: action.nativeSessionId!.slice(0, 8), nativeSessionId: action.nativeSessionId!, launchId: action.launchId! });
    context.services.flow.send({ type: 'adhoc', prompt: 'held', repoRoot: 'D:/git/widgets', start: true });
    await context.activity.settled();

    const session = context.store.sessions.activeSessions()[0]!;

    expect(context.services.reports.contract(session.nativeSessionId!, 'resume')).toBe(conversationRules(join(session.cwd, '.wip', 'artifacts', `w${session.workItemId}`)));
    expect(context.services.reports.contract(session.nativeSessionId!, 'resume')).toContain(`artifact folder, \`${join(session.cwd, '.wip', 'artifacts', `w${session.workItemId}`)}\``);
    expect(context.services.reports.contract(session.nativeSessionId!, 'compact')).toMatch(/^Report to Switchboard with these commands:\n[\s\S]*\n\n## Conversation view\n/);
    // The rules carry the dictation section, after a resume and after a compaction.
    expect(context.services.reports.contract(session.nativeSessionId!, 'resume')).toContain('## Dictated messages');
    expect(context.services.reports.contract(session.nativeSessionId!, 'compact')).toContain('## Dictated messages');
    context.services.stop();
  });

  it('gives a session Switchboard does not hold nothing after a resume or a compaction', async () => {
    const { source, services, activity, store } = setup();

    source.result = { tickets: [issue('8')] };
    await services.sources.poll('github');
    await activity.settled();
    store.sessions.updateSession('s1', { providerRecord: null, launchId: null });

    const native = store.sessions.session('s1')!.nativeSessionId!;

    expect(services.reports.contract(native, 'resume')).toBeNull();
    expect(services.reports.contract(native, 'compact')).toBeNull();
    services.stop();
  });

  it('changes no held session when the holder read fails, and logs the failure', async () => {
    const codeMode = fakeRunner({ observe: async () => ({ error: 'The terminal holder did not answer.' }) });
    const { services, store, logs } = await twoSessions(codeMode);

    await services.roster.read();

    expect(codeMode.stops).toEqual([]);
    // No runner reads a session Switchboard does not hold, so the read ends it whatever the holder answers, without a failure.
    expect(store.sessions.session('s1')).toMatchObject({ state: 'ended', outcome: null });
    expect(store.sessions.session('s2')).toMatchObject({ state: 'running', released: false });
    expect(logs).toContain('sessions: could not list running Code Mode sessions: The terminal holder did not answer; trying again');
    services.stop();
  });

  it('ends the sessions of a gone holder with the cause, not as finished runs', async () => {
    const codeMode = fakeRunner({ observe: async () => ({ sessions: [], forks: [], gone: true }) });
    const { services, store } = await twoSessions(codeMode);

    await services.roster.read();

    expect(store.sessions.session('s2')).toMatchObject({ state: 'ended', outcome: 'failed', outcomeDetail: 'The terminal holder stopped.' });
    expect(store.work.workItem(store.sessions.session('s2')!.workItemId)).toMatchObject({ status: 'blocked', error: 'The terminal holder stopped.' });
    expect(store.sessions.session('s1')).toMatchObject({ state: 'ended', outcome: null, outcomeDetail: null });
    services.stop();
  });

  it('defers the idle end of a held session while a terminal is attached, then ends it at a later read', async () => {
    let clients = 1;
    const codeMode = fakeRunner({ heldActivity: async () => ({ clients, lastInputAt: null }) });
    const { services, activity, store, logs } = await twoSessions(codeMode);

    codeMode.observe = async (sessions) => ({ sessions: sessions.map((session) => ({ sessionId: session.id, state: 'idle' as const, detail: null })), idle: ['s2'] });
    await services.roster.read();
    await activity.settled();

    expect(store.sessions.session('s2')).toMatchObject({ state: 'idle', releasing: true, released: false });
    expect(codeMode.stops).toEqual([]);
    expect(logs).toContain('end of held session s2 deferred: 1 terminal is attached');

    clients = 0;
    await services.roster.read();
    await activity.settled();

    expect(codeMode.stops).toEqual(['s2']);
    expect(store.sessions.session('s2')).toMatchObject({ state: 'ended', released: true, releasing: false });
    services.stop();
  });

  it('keeps a deferred end through a new turn, still deferring it while a terminal is attached', async () => {
    const codeMode = fakeRunner({ heldActivity: async () => ({ clients: 1, lastInputAt: null }) });
    const { services, activity, store, logs } = await twoSessions(codeMode);

    codeMode.observe = async (sessions) => ({ sessions: sessions.map((session) => ({ sessionId: session.id, state: 'idle' as const, detail: null })), idle: ['s2'] });
    await services.roster.read();
    await activity.settled();
    codeMode.observe = async (sessions) => ({ sessions: sessions.map((session) => ({ sessionId: session.id, state: 'running' as const, detail: null })) });
    await services.roster.read();
    await activity.settled();

    await services.roster.read();
    await activity.settled();

    expect(store.sessions.session('s2')).toMatchObject({ state: 'running', releasing: true, released: false });
    expect(codeMode.stops).toEqual([]);
    expect(logs.filter((line) => line.startsWith('end of held session s2'))).toEqual(['end of held session s2 deferred: 1 terminal is attached']);
    services.stop();
  });

  it('ends the held sessions when a holder lookup finds none, as before a start replaces it, but not a starting one', async () => {
    const { services, store, logs } = await twoSessions(fakeRunner());

    store.sessions.updateSession('s1', { providerRecord: heldRecord(true), state: 'starting' });
    // The holder exits: its record goes and its lock is free.
    rmSync(recordPath(join(home, '.switchboard')));
    services.holder['deps'].lockHeld = async () => false;
    expect(await services.holder.find(false)).toEqual({ gone: true });

    expect(store.sessions.session('s2')).toMatchObject({ state: 'ended', outcome: 'failed', outcomeDetail: 'The terminal holder stopped.' });
    expect(store.sessions.session('s1')).toMatchObject({ state: 'starting' });
    expect(logs).toContain('session s2 ended: the terminal holder stopped');
    services.stop();
  });

  it('defers an end while input after the turn may be a prompt not yet observed, and ends it only once that input is an idle limit old (PRD R95)', async () => {
    let now = T0;
    const codeMode = fakeRunner({ heldActivity: async () => ({ clients: 0, lastInputAt: T0 + 1_000 }) });
    const context = setup(config(), () => now, { codeMode });

    context.services.flow.send({ type: 'adhoc', prompt: 'held', repoRoot: 'D:/git/widgets', start: true });
    await context.activity.settled();
    context.store.sessions.updateSession('s1', { providerRecord: heldRecord(true), launchId: 'launch-1', state: 'idle', stateAt: T0, releasing: true });
    codeMode.observe = async (sessions) => ({ sessions: sessions.map((session) => ({ sessionId: session.id, state: 'idle' as const, detail: null })), idle: sessions.map((session) => session.id) });
    now = T0 + 2_000;
    await context.services.roster.read();
    await context.activity.settled();

    expect(codeMode.stops).toEqual([]);
    expect(context.logs).toContain('end of held session s1 deferred: input arrived after its turn');

    // Input a minute old is no longer a prompt on its way, but the operator was there: the end waits for the idle limit from it.
    now = T0 + 1_000 + INPUT_SETTLE_MS;
    await context.services.roster.read();
    await context.activity.settled();

    expect(codeMode.stops).toEqual([]);

    now = T0 + 1_000 + CODE_MODE_IDLE_MS - 1;
    await context.services.roster.read();
    await context.activity.settled();

    expect(codeMode.stops).toEqual([]);

    now = T0 + 1_000 + CODE_MODE_IDLE_MS;
    await context.services.roster.read();
    await context.activity.settled();

    expect(codeMode.stops).toEqual(['s1']);
    context.services.stop();
  });

  it('measures input against the turn end its marker records, not when the server applied it, and skips an end the marker shows a new turn for', async () => {
    let now = T0 + 3_000;
    let marker = { at: T0, observed: { state: 'idle' as const, detail: null } };
    const codeMode = fakeRunner({ heldActivity: async () => ({ clients: 0, lastInputAt: T0 + 1_000 }), markers: () => new Map([['s1-native', marker]]) as never });
    const context = setup(config(), () => now, { codeMode });

    context.services.flow.send({ type: 'adhoc', prompt: 'held', repoRoot: 'D:/git/widgets', start: true });
    await context.activity.settled();
    context.store.sessions.updateSession('s1', { providerRecord: heldRecord(true), launchId: 'launch-1', state: 'idle', stateAt: T0 + 2_000, releasing: true });
    codeMode.observe = idleUnread;
    await context.services.roster.read();
    await context.activity.settled();

    expect(codeMode.stops).toEqual([]);
    expect(context.logs).toContain('end of held session s1 deferred: input arrived after its turn');

    marker = { at: T0 + 1_500, observed: { state: 'running', detail: null } as never };
    now = T0 + 1_000 + INPUT_SETTLE_MS;
    await context.services.roster.read();
    await context.activity.settled();

    expect(codeMode.stops).toEqual([]);
    expect(context.logs).toContain('end of held session s1 skipped: its last marker is not a turn end');
    context.services.stop();
  });

  it('ends a session whose last marker is a manual compaction once its input and output are an idle limit old', async () => {
    let now = T0 + 3_000;
    const marker = { at: T0 + 2_000, observed: null, compacted: true as const };
    const codeMode = fakeRunner({ heldActivity: async () => ({ clients: 0, lastInputAt: T0 + 1_000, lastOutputAt: T0 + 2_500 }), markers: () => new Map([['s1-native', marker]]) as never });
    const context = setup(config(), () => now, { codeMode });

    context.services.flow.send({ type: 'adhoc', prompt: 'held', repoRoot: 'D:/git/widgets', start: true });
    await context.activity.settled();
    context.store.sessions.updateSession('s1', { providerRecord: heldRecord(true), launchId: 'launch-1', state: 'idle', stateAt: T0, releasing: true });
    codeMode.observe = idleUnread;
    await context.services.roster.read();
    await context.activity.settled();

    expect(codeMode.stops).toEqual([]);

    now = T0 + 2_500 + CODE_MODE_IDLE_MS - 1;
    await context.services.roster.read();
    await context.activity.settled();

    expect(codeMode.stops).toEqual([]);

    now = T0 + 2_500 + CODE_MODE_IDLE_MS;
    await context.services.roster.read();
    await context.activity.settled();

    expect(codeMode.stops).toEqual(['s1']);
    context.services.stop();
  });

  it('defers an end when a turn began and ended after the read that found the session idle, until the idle limit passes from that turn end (PRD R95)', async () => {
    let now = T0 + CODE_MODE_IDLE_MS;
    let marker = { at: T0, observed: { state: 'idle' as const, detail: null } };
    const codeMode = fakeRunner({ heldActivity: async () => ({ clients: 0, lastInputAt: null }), markers: () => new Map([['s1-native', marker]]) as never });
    const context = setup(config(), () => now, { codeMode });

    context.services.flow.send({ type: 'adhoc', prompt: 'held', repoRoot: 'D:/git/widgets', start: true });
    await context.activity.settled();
    context.store.sessions.updateSession('s1', { providerRecord: heldRecord(true), launchId: 'launch-1', state: 'idle', stateAt: T0, releasing: true });
    codeMode.observe = idleUnread;
    // A wakeup ran a whole turn between the idle read and the end.
    marker = { at: now - 1_000, observed: { state: 'idle', detail: null } };
    await context.services.roster.read();
    await context.activity.settled();

    expect(codeMode.stops).toEqual([]);
    expect(context.logs).toContain('end of held session s1 deferred: it was active within the idle limit');

    now = marker.at + CODE_MODE_IDLE_MS;
    await context.services.roster.read();
    await context.activity.settled();

    expect(codeMode.stops).toEqual(['s1']);
    context.services.stop();
  });

  it('keeps a session whose end was deferred once a usage limit is found, however long it has been idle (PRD R95, R111)', async () => {
    const now = T0 + 2 * CODE_MODE_IDLE_MS;
    const marker = { at: T0, observed: { state: 'idle' as const, detail: null } };
    const codeMode = fakeRunner({ heldActivity: async () => ({ clients: 0, lastInputAt: null }), markers: () => new Map([['s1-native', marker]]) as never });
    const context = setup(config(), () => now, { codeMode });

    context.services.flow.send({ type: 'adhoc', prompt: 'held', repoRoot: 'D:/git/widgets', start: true });
    await context.activity.settled();
    context.store.sessions.updateSession('s1', {
      providerRecord: heldRecord(true), launchId: 'launch-1', state: 'idle', stateAt: T0, releasing: true,
      rateLimit: { kind: 'usage', window: null, message: null, resetsAt: now + 60_000, exact: true, cli: false, since: now, at: now, launchId: 'launch-1', attempts: 0, nextAt: now + 60_000 },
    });
    codeMode.observe = idleUnread;
    await context.services.roster.read();
    await context.activity.settled();

    expect(codeMode.stops).toEqual([]);
    expect(context.logs).toContain('end of held session s1 deferred: it waits on its usage limit');
    context.services.stop();
  });

  it('skips an end when a marker with no state, such as a PreToolUse that replaced the prompt marker, is newer than the input', async () => {
    const now = T0 + 3_000;
    const marker = { at: T0 + 2_000, observed: null };
    const codeMode = fakeRunner({ heldActivity: async () => ({ clients: 0, lastInputAt: T0 + 1_000 }), markers: () => new Map([['s1-native', marker]]) as never });
    const context = setup(config(), () => now, { codeMode });

    context.services.flow.send({ type: 'adhoc', prompt: 'held', repoRoot: 'D:/git/widgets', start: true });
    await context.activity.settled();
    context.store.sessions.updateSession('s1', { providerRecord: heldRecord(true), launchId: 'launch-1', state: 'idle', stateAt: T0, releasing: true });
    codeMode.observe = idleUnread;
    await context.services.roster.read();
    await context.activity.settled();

    expect(codeMode.stops).toEqual([]);
    expect(context.logs).toContain('end of held session s1 skipped: its last marker is not a turn end');
    context.services.stop();
  });

  it('ends a held session a stopped server left waiting to end, once, at the next roster read', async () => {
    let answer = () => {};
    const codeMode = fakeRunner({ heldActivity: () => new Promise((done) => (answer = () => done({ clients: 0, lastInputAt: null }))) });
    const { services, activity, store } = await twoSessions(codeMode);

    codeMode.observe = async (sessions) => ({ sessions: sessions.map((session) => ({ sessionId: session.id, state: 'idle' as const, detail: null })) });
    store.sessions.updateSession('s2', { state: 'idle', releasing: true });
    const first = services.roster.read();

    await first;
    await services.roster.read();
    answer();
    await activity.settled();

    expect(codeMode.stops).toEqual(['s2']);
    expect(store.sessions.session('s2')).toMatchObject({ state: 'ended', released: true });
    services.stop();
  });

  it('tries a deferred end again only at a read that is not stale and finds the session idle past the limit, once the first read tried the ends a stopped server left (PRD R95)', async () => {
    let clients = 1;
    let activityReads = 0;
    const codeMode = fakeRunner({ heldActivity: async () => (activityReads++, { clients, lastInputAt: null }) });
    const { services, activity, store } = await twoSessions(codeMode);
    const observed = (idle: string[]): SessionRunner['observe'] => async (sessions) => ({ sessions: sessions.map((session) => ({ sessionId: session.id, state: 'idle' as const, detail: null })), idle });
    const read = async () => {
      await services.roster.read();
      await activity.settled();
    };

    codeMode.observe = observed([]);
    store.sessions.updateSession('s2', { state: 'idle', releasing: true });
    await read();

    expect(activityReads).toBe(1);

    // Reads that do not find it idle past the limit leave it to wait, without asking the holder.
    clients = 0;
    await read();
    await read();

    expect(activityReads).toBe(1);
    expect(codeMode.stops).toEqual([]);

    // A question reported while the read ran makes it stale, so its idle list tries nothing; the read it runs again finds the session busy (PRD R70).
    codeMode.observe = async (sessions) => {
      store.sessions.updateSession('s2', { question: { id: 'q1', text: 'Which port?' } });
      codeMode.observe = observed([]);
      return observed(['s2'])(sessions);
    };
    await read();

    expect(activityReads).toBe(1);

    codeMode.observe = observed(['s2']);
    await read();

    expect(activityReads).toBe(2);
    expect(codeMode.stops).toEqual(['s2']);
    services.stop();
  });

  it("ends a Code Mode session that finishes starting after Delete removed its work item, Delete's stop waiting in the lane for the start", async () => {
    let started = () => {};
    const codeMode = fakeRunner();
    const { services, activity, store, logs } = setup(config(), () => T0, { codeMode });

    codeMode.start = (action) => new Promise((done) => (started = () => done({ shortId: 'short', nativeSessionId: 'native', launchId: 'launch' })));
    services.flow.send({ type: 'adhoc', prompt: 'held', repoRoot: 'D:/git/widgets', start: false });
    store.sessions.insertSession({ id: 's9', workItemId: 1, kind: 'task', provider: 'claude', cwd: 'D:/git/widgets', state: 'starting', stateAt: T0, stateDetail: null, outcome: null, outcomeDetail: null, startedAt: T0, endedAt: null, released: false, releasing: false, question: null, reports: [], retiredIds: [], nativeSessionId: null, shortId: null, providerRecord: heldRecord(true), launchId: null });

    const start = services.flow.run({ type: 'start-session', sessionId: 's9', workItemId: 1, kind: 'task', provider: 'claude', cwd: 'D:/git/widgets', prompt: 'p', contract: 'c', name: 'n', permissionMode: 'auto', model: null, providerRecord: heldRecord(true) });

    expect(services.flow.send({ type: 'delete', workItemId: 1 }).refused).toBeNull();
    await new Promise((resolve) => setImmediate(resolve));
    // Delete's stop waits for the start, so it ends what the start started rather than a process not spawned yet.
    expect(codeMode.stops).toEqual([]);
    started();
    await start;
    await activity.settled();

    expect(store.sessions.session('s9')).toBeNull();
    expect(codeMode.stops).toEqual(['s9', 's9']);
    expect(logs).toContain('session s9 started after its work item was deleted; ended it');
    services.stop();
  });

  it('keeps a start past its deadline starting with why for the roster reads, and runs a Stop admitted meanwhile before its late result, which then ends what it started', async () => {
    const started = deferred();
    const codeMode = fakeRunner();
    const start = codeMode.start;
    const { services, activity, store, logs } = setup(config(), () => T0, { codeMode }, undefined, {}, { deadlines: { start: 5 } });

    codeMode.start = async (action) => {
      await started.promise;
      return start(action);
    };
    services.flow.send({ type: 'adhoc', prompt: 'held', repoRoot: 'D:/git/widgets', start: true });
    await activity.settled();

    const why = 'The start did not finish within 0.005 seconds; Switchboard checks it again at each roster read.';

    expect(store.sessions.session('s1')).toMatchObject({ state: 'starting' });
    expect(store.work.workItem(1)!.error).toBe(why);
    expect(logs).toContain(`session s1: ${why}`);

    expect(services.flow.send({ type: 'stop', workItemId: 1 }).refused).toBeNull();
    await activity.settled();
    expect(store.sessions.session('s1')).toMatchObject({ state: 'ended', outcome: 'stopped' });
    expect(codeMode.stops).toEqual(['s1']);

    started.resolve();
    await vi.waitFor(() => expect(codeMode.stops).toEqual(['s1', 's1']));
    expect(store.sessions.session('s1')).toMatchObject({ state: 'ended', outcome: 'stopped' });
    expect(logs).toContain('session s1 finished starting after it ended; ended it');
    services.stop();
  });

  it.each(['the Stop within its deadline', 'the Stop past its deadline', 'a roster read that finds the spawn first', 'a roster read after the start answered, before the Stop answers'] as const)('ends what a start past its deadline spawned under a launch a Stop ran for, which found no process, with %s', async (variant) => {
    const spawn = deferred();
    const answer = deferred();
    const stopping = deferred();
    const codeMode = fakeRunner();
    const start = codeMode.start;
    const stop = codeMode.stop;
    const { services, activity, store, logs } = setup(config(), () => T0, { codeMode }, undefined, {}, { deadlines: { start: 5, ...(variant === 'the Stop past its deadline' ? { stop: 5 } : {}) } });
    // The processes in the holder by launch: a kill ends only the launch it names, and a reconcile finds a live one.
    const live = new Set<string>();

    codeMode.start = async (action) => {
      await spawn.promise;
      live.add(action.launchId!);
      await answer.promise;
      return { ...(await start(action)), launchId: action.launchId! };
    };
    codeMode.reconcile = async (sessions) =>
      sessions.map((one) => (live.has(one.launchId ?? '') ? { sessionId: one.id, started: { shortId: `${one.id}-short`, nativeSessionId: `${one.id}-native`, launchId: one.launchId! } } : { sessionId: one.id, failed: 'The terminal holder does not hold the session.' }));
    services.flow.send({ type: 'adhoc', prompt: 'held', repoRoot: 'D:/git/widgets', start: true });
    await activity.settled();
    expect(store.sessions.session('s1')).toMatchObject({ state: 'starting' });

    const launch = store.sessions.session('s1')!.launchId!;
    // The Stop's holder kill finds no process yet, and answers late.
    const kills: boolean[] = [];

    codeMode.stop = async (target, reason) => {
      kills.push(live.delete(target.launchId ?? ''));

      if (kills.length === 1) {
        await stopping.promise;
      }

      return stop(target, reason);
    };
    expect(services.flow.send({ type: 'stop', workItemId: 1 }).refused).toBeNull();
    await vi.waitFor(() => expect(kills).toEqual([false]));

    if (variant === 'the Stop past its deadline') {
      await vi.waitFor(() => expect(store.work.workItem(1)!.error).toMatch(/^Stop failed: /));
    }

    // The spawn appears while the Stop has not answered.
    spawn.resolve();
    await vi.waitFor(() => expect(live).toEqual(new Set([launch])));

    if (variant === 'a roster read that finds the spawn first') {
      await services.roster.read();
    }

    // The start answers: what it spawned is killed at once, while the Stop's own answer is still held.
    answer.resolve();
    await vi.waitFor(() => expect(kills).toEqual([false, true]));
    expect(live.size).toBe(0);

    if (variant === 'a roster read after the start answered, before the Stop answers') {
      await services.roster.read();
    }

    stopping.resolve();
    await activity.settled();

    // The Stop's success settles the work item as stopped.
    await vi.waitFor(() => expect(store.sessions.session('s1')).toMatchObject({ state: 'ended', outcome: 'stopped' }));
    expect(store.work.workItem(1)).toMatchObject({ status: 'blocked', error: 'Stopped by you.' });
    expect(logs).toContain('session s1 finished starting after a stop reached it; ended it');
    services.stop();
  });

  it('stops a session Stop asked for during its start by the IDs the start gave it, once the start finishes', async () => {
    const started = deferred();
    const codeMode = fakeRunner();
    const start = codeMode.start;
    const { services, activity, store } = setup(config(), () => T0, { codeMode });

    codeMode.start = async (action) => {
      await started.promise;
      return start(action);
    };
    services.flow.send({ type: 'adhoc', prompt: 'held', repoRoot: 'D:/git/widgets', start: true });
    await new Promise((resolve) => setImmediate(resolve));
    expect(services.flow.send({ type: 'stop', workItemId: 1 }).refused).toBeNull();
    started.resolve();
    await activity.settled();

    expect(codeMode.stops).toEqual(['s1']);
    expect(store.sessions.session('s1')).toMatchObject({ state: 'ended', outcome: 'stopped', shortId: 's1-short' });
    expect(store.work.workItem(1)).toMatchObject({ status: 'blocked', error: 'Stopped by you.' });
    services.stop();
  });

  it("applies the roster's observations of a session while its Stop hangs, and the Stop's result once it comes", async () => {
    const stopped = deferred();
    const codeMode = fakeRunner();
    const { services, activity, store } = setup(config(), () => T0, { codeMode });

    services.flow.send({ type: 'adhoc', prompt: 'held', repoRoot: 'D:/git/widgets', start: true });
    await activity.settled();
    codeMode.stop = async (target) => {
      await stopped.promise;
      codeMode.stops.push(target.sessionId);
      return null;
    };
    expect(services.flow.send({ type: 'stop', workItemId: 1 }).refused).toBeNull();
    codeMode.observe = async (sessions) => ({ sessions: sessions.map((one) => ({ sessionId: one.id, state: 'waiting' as const, detail: 'Allow Bash?' })) });

    await services.roster.read();
    expect(store.sessions.session('s1')).toMatchObject({ state: 'waiting', stateDetail: 'Allow Bash?' });
    stopped.resolve();
    await activity.settled();
    expect(store.sessions.session('s1')).toMatchObject({ state: 'ended', outcome: 'stopped' });
    expect(codeMode.stops).toEqual(['s1']);
    services.stop();
  });

  it("ignores the failure of a stop past its deadline that comes after a later operation of the session started, such as a later launch's program in the holder", async () => {
    const answered = deferred();
    const codeMode = fakeRunner();
    const { services, activity, store, logs } = setup(config(), () => T0, { codeMode }, undefined, {}, { deadlines: { stop: 5 } });

    services.flow.send({ type: 'adhoc', prompt: 'held', repoRoot: 'D:/git/widgets', start: true });
    await activity.settled();
    codeMode.stop = async () => {
      await answered.promise;
      return { error: 'The terminal holder runs session s1 under another launch than launch-1, so it was not stopped.' };
    };
    expect(services.flow.send({ type: 'stop', workItemId: 1 }).refused).toBeNull();
    await activity.settled();
    await services.lanes.run('s1', 'resume', async () => undefined, () => undefined);

    const session = store.sessions.session('s1');
    const workItem = store.work.workItem(1);

    answered.resolve();
    await vi.waitFor(() => expect(logs).toContain('stop of session s1 finished after a later operation started; its result was ignored'));
    await activity.settled();
    expect(store.sessions.session('s1')).toEqual(session);
    expect(store.work.workItem(1)).toEqual(workItem);
    services.stop();
  });

  it('ends a Codex app-server thread that finishes starting after Delete removed its work item', async () => {
    const begun = deferred();
    const finish = deferred();
    const codexAppServer = fakeRunner({
      start: async () => {
        begun.resolve();
        await finish.promise;
        return { shortId: 'thread-1', nativeSessionId: 'thread-1', launchId: 'launch' };
      },
    });
    const { services, store, logs } = setup(config({ provider: 'codex' }), () => T0, { codexAppServer });

    services.flow.send({ type: 'adhoc', prompt: 'Do work', repoRoot: 'D:/git/widgets', start: true });
    await begun.promise;
    expect(store.sessions.session('s1')).toMatchObject({ providerRecord: threadRecord(null), state: 'starting', nativeSessionId: null });

    expect(services.flow.send({ type: 'delete', workItemId: 1 }).refused).toBeNull();
    expect(store.sessions.session('s1')).toBeNull();
    finish.resolve();
    await vi.waitFor(() => expect(logs).toContain('session s1 started after its work item was deleted; ended it'));

    // The start's own stop once it returns the thread, then Delete's stop, which waited in the session's lane.
    expect(codexAppServer.stops).toEqual(['s1', 's1']);
    services.stop();
  });

  it('refuses a report from another Claude session ID than the held session\'s', async () => {
    const { services, store } = await twoSessions(fakeRunner());

    expect(await services.reports.report({ sessionId: 's2', kind: 'stage', stage: 'testing' } as never, claudeCopy('other-native-uuid'))).toEqual({ refused: 'Session other-na is not the session Switchboard started, so the report was not recorded.' });
    expect(await services.reports.report({ sessionId: 's2', kind: 'stage', stage: 'testing' } as never, claudeCopy('s2-native'))).toEqual({ refused: null });
    expect(store.conversations.workItemState(store.sessions.session('s2')!.workItemId)?.headline).toBe('testing');
    services.stop();
  });
});
