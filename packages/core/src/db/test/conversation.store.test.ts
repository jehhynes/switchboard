import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { legacyDb } from './legacyDb.js';
import { ownersSql, storeOwners } from './owners.js';
import { CONVERSATION_RETENTION, MIGRATIONS, Store, TURN_SLACK_MS } from '../../index.js';
import type { ConversationReply } from '../../index.js';
import { migrated } from './migrated.js';

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const reply = (id: string, at: number, patch: Partial<ConversationReply> = {}): Omit<ConversationReply, 'ord' | 'seenAt'> => ({
  id, sessionId: 's1', workItemId: 1, at, kind: 'reply', answers: null, opening: id, source: 'transcript', replaces: null, rewrittenBy: null, withdrawn: false, transcriptUuid: null, ...patch,
});

/** A reply with no primary response, as the store keeps it. */
const noPrimary = { primaryResponse: null } as const;

describe('conversation store', () => {
  it('keeps the questions a message answered, null for one stored without them, and the dismissed questions until a message tells the session (PRD R103)', () => {
    const store = migrated.open();
    storeOwners(store, [1, 2], { s1: 1, s2: 2, s9: 2 });
    const answers = [{ replyId: 'r1', slug: 'port-choice', letters: ['B'], other: '', via: 'card' as const }, { replyId: 'r1', slug: 'keep-route', letters: [], other: '', via: 'card' as const, dismissed: true }];

    store.conversations.addMessage({ id: 'm1', sessionId: 's1', workItemId: 1, at: 10, origin: 'typed', text: '[answers]', transcriptUuid: null, provisional: true, withdrawn: false, delivery: 'open', error: null, opId: 'o', pastedAt: null, answers });
    store.conversations.addMessage({ id: 'm2', sessionId: 's1', workItemId: 1, at: 11, origin: 'typed', text: 'hi', transcriptUuid: null, provisional: true, withdrawn: false, delivery: 'open', error: null, opId: 'p', pastedAt: null, answers: [] });
    store.conversations.addMessage({ id: 'm3', sessionId: 's1', workItemId: 1, at: 12, origin: 'terminal', text: 'hi', transcriptUuid: 'support', provisional: false, withdrawn: false, delivery: null, error: null, opId: null, pastedAt: null });

    expect(store.conversations.message('m1')?.answers).toEqual(answers);
    expect(store.conversations.message('m2')?.answers).toEqual([]);
    expect(store.conversations.message('m3')).not.toHaveProperty('answers');
    expect(Object.fromEntries(store.conversations.conversation('s1', null, 10).items.map((item) => [item.id, item.type === 'message' ? (item.answers ?? null) : undefined]))).toEqual({ m1: answers, m2: [], m3: null });

    store.conversations.addDismissal('s1', 'r1', 'keep-route', 20);
    store.conversations.addDismissal('s1', 'r1', 'keep-route', 30);
    store.conversations.addDismissal('s1', 'r2', 'colour', 25);
    store.conversations.addDismissal('s2', 'r9', 'other-session', 26);
    store.conversations.addDismissal('s1', 'r3', 'after-item', 27, 'm2');
    expect(store.conversations.dismissals('s1')).toEqual([{ replyId: 'r1', slug: 'keep-route', at: 20, afterId: null, reportedIn: null }, { replyId: 'r2', slug: 'colour', at: 25, afterId: null, reportedIn: null }, { replyId: 'r3', slug: 'after-item', at: 27, afterId: 'm2', reportedIn: null }]);
    store.conversations.reportDismissals('s1', [{ replyId: 'r1', slug: 'keep-route' }], 'm1');
    expect(store.conversations.dismissals('s1').map((one) => one.reportedIn)).toEqual(['m1', null, null]);
    expect(store.conversations.dismissals('s2')).toHaveLength(1);
    // A message that was not sent told nothing.
    store.conversations.unreportDismissals('s1', 'm1');
    expect(store.conversations.dismissals('s1').map((one) => one.reportedIn)).toEqual([null, null, null]);
  });

  it('advances a session\'s conversation revision on each write to its items, dismissals or carried questions, and on no read (PRD R103)', () => {
    const store = migrated.open();
    storeOwners(store, [1, 2], { s1: 1, s2: 2, s9: 2 });
    const revisions: string[] = [];
    const step = (write: () => void) => {
      const before = store.conversations.conversationRevision('s1');
      const other = store.conversations.conversationRevision('s2');

      write();
      revisions.push(store.conversations.conversationRevision('s1'));
      expect(store.conversations.conversationRevision('s1')).not.toBe(before);
      expect(store.conversations.conversationRevision('s2')).toBe(other);
    };

    step(() => store.conversations.addMessage({ id: 'm1', sessionId: 's1', workItemId: 1, at: 10, origin: 'typed', text: 'hi', transcriptUuid: null, provisional: true, withdrawn: false, delivery: 'open', error: null, opId: 'o', pastedAt: null }));
    step(() => store.conversations.updateMessage('m1', { delivery: 'sent' }));
    step(() => store.conversations.placeLast('m1'));
    step(() => store.conversations.addReply(reply('r1', 20)));
    step(() => store.conversations.updateReply('r1', { rewrittenBy: 'r2' }));
    step(() => store.conversations.addDismissal('s1', 'r1', 'port-choice', 30));
    step(() => store.conversations.reportDismissals('s1', [{ replyId: 'r1', slug: 'port-choice' }], 'm1'));
    step(() => store.conversations.unreportDismissals('s1', 'm1'));
    step(() => store.conversations.setQuestionCarry('s1', [{ key: 'reply:r0#old' }]));
    step(() => store.conversations.deleteMessage('m1'));
    expect(new Set(revisions).size).toBe(revisions.length);

    const now = store.conversations.conversationRevision('s1');

    store.conversations.conversation('s1', null, 10);
    store.conversations.dismissals('s1');
    store.conversations.questionCarry('s1');
    expect(store.conversations.conversationRevision('s1')).toBe(now);
  });

  it('hands the items retention deletes to beforePrune, oldest first, and keeps carried questions until replaced (PRD R103)', () => {
    const store = migrated.open();
    storeOwners(store, [1, 2], { s1: 1, s2: 2, s9: 2 });
    const pruned: string[][] = [];

    store.conversations.beforePrune = (sessionId, items) => pruned.push([sessionId, ...items.map((item) => item.id)]);

    for (let index = 0; index < CONVERSATION_RETENTION; index++) {
      store.conversations.addReply(reply(`r${index}`, index));
    }

    expect(pruned).toEqual([]);
    store.conversations.addReply(reply('next', 1000));
    store.conversations.addReply(reply('again', 1001));
    expect(pruned).toEqual([['s1', 'r0'], ['s1', 'r1']]);

    expect(store.conversations.questionCarry('s1')).toEqual([]);
    store.conversations.setQuestionCarry('s1', [{ key: 'reply:r0#port-choice', state: 'open' }]);
    expect(store.conversations.questionCarry('s1')).toEqual([{ key: 'reply:r0#port-choice', state: 'open' }]);
    expect(store.conversations.questionCarry('s2')).toEqual([]);
    store.conversations.setQuestionCarry('s1', []);
    expect(store.conversations.questionCarry('s1')).toEqual([]);
  });

  it("keeps a reply's primary response, null for one without", () => {
    const store = migrated.open();
    storeOwners(store, [1, 2], { s1: 1, s2: 2, s9: 2 });

    store.conversations.addReply(reply('r1', 20, { primaryResponse: 'Done.' }));
    store.conversations.addReply(reply('r2', 21));

    expect(store.conversations.reply('r1')).toMatchObject({ primaryResponse: 'Done.' });
    expect(store.conversations.reply('r2')).toMatchObject(noPrimary);
  });

  it('keeps a dictated message\'s voice origin and matches voice messages as typed ones', () => {
    const store = migrated.open();
    storeOwners(store, [1, 2], { s1: 1, s2: 2, s9: 2 });

    store.conversations.addMessage({ id: 'v1', sessionId: 's1', workItemId: 1, at: 10, origin: 'voice', text: 'fix the login flow', transcriptUuid: null, provisional: true, withdrawn: false, delivery: 'open', error: null, opId: 'o', pastedAt: 12 });
    store.conversations.addMessage({ id: 't1', sessionId: 's1', workItemId: 1, at: 12, origin: 'typed', text: 'hi', transcriptUuid: null, provisional: true, withdrawn: false, delivery: 'open', error: null, opId: 'q', pastedAt: 14 });

    expect(store.conversations.message('v1')).toMatchObject({ origin: 'voice', text: 'fix the login flow' });
    expect(store.conversations.typedAwaitingTranscript('s1').map((message) => message.id)).toEqual(['v1', 't1']);
  });

  it("keeps a session's statuses in the order read, updates one in place and keeps the newest CONVERSATION_RETENTION", () => {
    const store = migrated.open();
    storeOwners(store, [1, 2], { s1: 1, s2: 2, s9: 2 });
    const state = (id: string, sessionId = 's1', body: string | null = id) => store.conversations.setState({ id, sessionId, workItemId: 1, replyId: `r-${id}`, at: 10, headline: `h-${id}`, body });

    expect(store.conversations.latestState('s1')).toBeNull();
    state('a');
    state('b');
    state('other', 's2');
    state('c');
    // A later line of the same reply updates its state and keeps its place.
    state('a', 's1', 'a, longer');

    // No session row: its turn cannot be established, so the state is stored turn-ended.
    expect(store.conversations.state('a')).toEqual({ id: 'a', sessionId: 's1', workItemId: 1, replyId: 'r-a', at: 10, headline: 'h-a', body: 'a, longer', turnEnded: true, seenAt: null });
    expect(store.conversations.latestState('s1')?.id).toBe('c');
    expect(store.conversations.workItemState(1)?.id).toBe('c');
    expect(store.conversations.workItemState(2)).toBeNull();
    expect(store.conversations.workItemStates(1).map((kept) => kept.id)).toEqual(['a', 'b', 'other', 'c']);

    for (let index = 0; index < CONVERSATION_RETENTION; index++) {
      state(`n${index}`);
    }

    expect(store.conversations.state('c')).toBeNull();
    expect(store.conversations.state('n0')).not.toBeNull();
    expect(store.conversations.state('other')).not.toBeNull();
    expect(store.conversations.workItemStates(1).filter((kept) => kept.sessionId === 's1')).toHaveLength(CONVERSATION_RETENTION);
  });

  it("stores a state current only during its session's turn, and ends it when the turn or the session ends", () => {
    const store = migrated.open();
    const ticket = store.work.insertTicket({ source: 'adhoc', sourceKey: '1', ref: '#1', sourceId: null, title: 't', url: '', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' } as never);
    const item = store.work.insertWorkItem({ ticketId: ticket.id, playbook: null, status: 'running', createdAt: 0 } as never);
    const session = (id: string, state: 'running' | 'idle' | 'waiting', turnAt: number | null) =>
      store.sessions.insertSession({ id, workItemId: item.id, kind: 'task', provider: 'claude', nativeSessionId: null, shortId: null, cwd: 'D:/w', state, stateAt: 0, turnAt, stateDetail: null, outcome: null, outcomeDetail: null, startedAt: 0, endedAt: null, released: false, releasing: false, question: null, reports: [], retiredIds: [] });
    const state = (id: string, sessionId: string, at: number) => store.conversations.setState({ id, sessionId, workItemId: item.id, replyId: null, at, headline: id, body: null });

    session('run', 'running', 100_000);
    session('idle', 'idle', 100_000);
    session('wait', 'waiting', null);
    state('now', 'run', 100_000);
    // Codex history gives a turn's whole second, so a little before the turn began still counts as the turn's.
    state('slack', 'run', 100_000 - TURN_SLACK_MS);
    // Replayed from an earlier turn.
    state('older', 'run', 100_000 - TURN_SLACK_MS - 1);
    state('late', 'idle', 200_000);
    state('waiting', 'wait', 1);

    expect([store.conversations.state('now'), store.conversations.state('slack'), store.conversations.state('older'), store.conversations.state('late'), store.conversations.state('waiting')].map((one) => one?.turnEnded)).toEqual([false, false, true, true, false]);

    // A move between running and waiting is the same turn; the turn's end ends every state of the session, and only that session's.
    store.sessions.updateSession('run', { state: 'waiting' });
    expect(store.conversations.state('now')?.turnEnded).toBe(false);
    store.sessions.updateSession('run', { state: 'idle' });
    expect(store.conversations.state('now')?.turnEnded).toBe(true);
    expect(store.conversations.state('waiting')?.turnEnded).toBe(false);
    store.sessions.updateSession('wait', { state: 'ended' });
    expect(store.conversations.state('waiting')?.turnEnded).toBe(true);

    // An update in place keeps its turn ended.
    state('now', 'run', 100_000);
    expect(store.conversations.state('now')?.turnEnded).toBe(true);
  });

  it('lists messages and replies in the order they were added, whatever their times, and pages older ones', () => {
    const store = migrated.open();
    storeOwners(store, [1, 2], { s1: 1, s2: 2, s9: 2 });

    store.conversations.addReply(reply('r1', 30));
    store.conversations.addMessage({ id: 'm1', sessionId: 's1', workItemId: 1, at: 10, origin: 'terminal', text: 'hi', transcriptUuid: 'u', provisional: false, withdrawn: false, delivery: null, error: null, opId: null, pastedAt: null });
    store.conversations.addReply(reply('r2', 20, { withdrawn: true }));
    store.conversations.addReply(reply('other', 15, { sessionId: 's2' }));

    expect(store.conversations.conversation('s1', null, 10)).toEqual({
      items: [
        { type: 'reply', ...reply('r1', 30), ...noPrimary, ord: 1, seenAt: null },
        { type: 'message', id: 'm1', sessionId: 's1', workItemId: 1, at: 10, origin: 'terminal', text: 'hi', transcriptUuid: 'u', provisional: false, withdrawn: false, delivery: null, error: null, opId: null, pastedAt: null, launch: null, ord: 2 },
        { type: 'reply', ...reply('r2', 20, { withdrawn: true }), ...noPrimary, ord: 3, seenAt: null },
      ],
      more: false,
    });
    expect(store.conversations.conversation('s1', 'r2', 1)).toMatchObject({ items: [{ id: 'm1' }], more: true });
    expect(store.conversations.conversation('s1', 'm1', 5)).toMatchObject({ items: [{ id: 'r1' }], more: false });
    // A cursor that is gone, or another session's, has nothing before it.
    expect(store.conversations.conversation('s1', 'deleted', 5)).toEqual({ items: [], more: false });
    expect(store.conversations.conversation('s2', 'r2', 5)).toEqual({ items: [], more: false });
    store.conversations.updateReply('r1', { rewrittenBy: 'r2', withdrawn: true });
    expect(store.conversations.reply('r1')).toMatchObject({ rewrittenBy: 'r2', withdrawn: true });
    expect(store.conversations.latestReplies('s1', 1).map((one) => one.id)).toEqual(['r2']);
    expect(store.conversations.latestMessageId('s1')).toBe('m1');
    expect(store.conversations.hasTranscriptEntry('s1', 'u')).toBe(true);
    expect(store.conversations.hasTranscriptEntry('s2', 'u')).toBe(false);
  });

  it('puts items not in the transcript yet after those in it, in the order first seen, and moves each to the end when its line is read', () => {
    const store = migrated.open();
    storeOwners(store, [1, 2], { s1: 1, s2: 2, s9: 2 });
    const message = (id: string, provisional: boolean) => store.conversations.addMessage({ id, sessionId: 's1', workItemId: 1, at: 1, origin: 'terminal', text: id, transcriptUuid: null, provisional, withdrawn: false, delivery: null, error: null, opId: null, pastedAt: null });
    const ids = () => store.conversations.conversation('s1', null, 10).items.map((item) => item.id);

    message('m1', false);
    message('sent', true);
    store.conversations.addReply(reply('screen', 2, { source: 'screen' }));
    store.conversations.addReply(reply('r1', 3));
    expect(ids()).toEqual(['m1', 'r1', 'sent', 'screen']);
    expect(store.conversations.provisionalMessages('s1').map((one) => one.id)).toEqual(['sent']);
    expect(store.conversations.latestMessageId('s1')).toBe('m1');

    // Paging crosses from the items not in the transcript to those in it.
    expect(store.conversations.conversation('s1', 'sent', 1)).toMatchObject({ items: [{ id: 'r1' }], more: true });
    expect(store.conversations.conversation('s1', 'screen', 5).items.map((item) => item.id)).toEqual(['m1', 'r1', 'sent']);

    // The reply's line is read first, then the message's.
    store.conversations.updateReply('screen', { source: 'transcript' });
    store.conversations.placeLast('screen');
    store.conversations.updateMessage('sent', { provisional: false, transcriptUuid: 'q1', at: 9 });
    store.conversations.placeLast('sent');
    expect(ids()).toEqual(['m1', 'r1', 'screen', 'sent']);
    expect(store.conversations.message('sent')).toMatchObject({ provisional: false, withdrawn: false, transcriptUuid: 'q1', at: 9 });
    expect(store.conversations.latestMessageId('s1')).toBe('sent');

    store.conversations.updateMessage('m1', { withdrawn: true });
    expect(store.conversations.message('m1')?.withdrawn).toBe(true);
    expect(store.conversations.message('gone')).toBeNull();
  });

  it('counts a withdrawn item as in the transcript, leaves withdrawn items out of a page before its limit, and finds the replies before one', () => {
    const store = migrated.open();
    storeOwners(store, [1, 2], { s1: 1, s2: 2, s9: 2 });
    const ids = (withdrawn = true) => store.conversations.conversation('s1', null, 10, withdrawn).items.map((item) => item.id);

    store.conversations.addReply(reply('r1', 1));
    store.conversations.addMessage({ id: 'gone', sessionId: 's1', workItemId: 1, at: 2, origin: 'terminal', text: 'x', transcriptUuid: null, provisional: true, withdrawn: true, delivery: null, error: null, opId: null, pastedAt: null });
    store.conversations.addReply(reply('screen', 3, { source: 'screen' }));
    store.conversations.addReply(reply('dead', 4, { source: 'screen', withdrawn: true }));
    store.conversations.addReply(reply('r2', 5));
    expect(ids()).toEqual(['r1', 'gone', 'dead', 'r2', 'screen']);
    expect(ids(false)).toEqual(['r1', 'r2', 'screen']);
    expect(store.conversations.conversation('s1', 'screen', 1, false)).toMatchObject({ items: [{ id: 'r2' }], more: true });

    // A rewrite's target is a reply before it; a screen copy still waiting comes after every transcript reply.
    expect(store.conversations.latestReplies('s1', 10, 'r2').map((one) => one.id)).toEqual(['dead', 'r1']);
    expect(store.conversations.latestReplies('s1', 10, 'screen').map((one) => one.id)).toEqual(['r2', 'dead', 'r1']);
    expect(store.conversations.latestReplies('s1', 10).map((one) => one.id)).toEqual(['screen', 'r2', 'dead', 'r1']);
    expect(store.conversations.latestReplies('s1', 10, 'unknown')).toEqual([]);
  });

  it(`keeps a session's newest ${CONVERSATION_RETENTION} items, and deletes a work item's conversation with it`, () => {
    const store = migrated.open();
    storeOwners(store, [1, 2], { s1: 1, s2: 2, s9: 2 });

    for (let at = 1; at <= CONVERSATION_RETENTION + 2; at++) {
      store.conversations.addReply(reply(`r${at}`, at));
    }

    const kept = store.conversations.conversation('s1', null, CONVERSATION_RETENTION + 10);

    expect(kept.items).toHaveLength(CONVERSATION_RETENTION);
    expect(kept.items[0]).toMatchObject({ id: 'r3' });

    // Items of one time are pruned to the exact count, oldest added first.
    for (let index = 0; index < CONVERSATION_RETENTION + 1; index++) {
      store.conversations.addReply(reply(`same${index}`, 1, { sessionId: 's9' }));
    }

    const same = store.conversations.conversation('s9', null, CONVERSATION_RETENTION + 10).items;

    expect(same).toHaveLength(CONVERSATION_RETENTION);
    expect(same[0]).toMatchObject({ id: 'same1' });
    expect(store.conversations.latestMessageId('s1')).toBeNull();
    store.conversations.setCheckpoint({ sessionId: 's1', transcript: 'a.jsonl', offset: 5, lastUuid: 'u', lastAt: 3 });
    expect(store.conversations.checkpoint('s1')).toEqual({ sessionId: 's1', transcript: 'a.jsonl', offset: 5, lastUuid: 'u', lastAt: 3 });
    store.conversations.setCheckpoint({ sessionId: 's1', transcript: 'b.jsonl', offset: 0, lastUuid: null, lastAt: 3 });
    expect(store.conversations.checkpoint('s1')).toMatchObject({ transcript: 'b.jsonl', offset: 0 });
  });

  it("drops a deleted work item's messages, replies, statuses and checkpoints", () => {
    const store = migrated.open();
    const ticket = store.work.insertTicket({ source: 'adhoc', sourceKey: '1', ref: '#1', sourceId: null, title: 't', url: '', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' } as never);
    const item = store.work.insertWorkItem({ ticketId: ticket.id, playbook: null, status: 'running', createdAt: 0 } as never);

    store.sessions.insertSession({ id: 's1', workItemId: item.id, kind: 'task', provider: 'claude', nativeSessionId: null, shortId: null, cwd: 'D:/w', state: 'running', stateAt: 0, stateDetail: null, outcome: null, outcomeDetail: null, startedAt: 0, endedAt: null, released: false, releasing: false, question: null, reports: [], retiredIds: [] });
    store.conversations.addReply(reply('r1', 1, { workItemId: item.id }));
    store.conversations.addMessage({ id: 'm1', sessionId: 's1', workItemId: item.id, at: 1, origin: 'terminal', text: 'x', transcriptUuid: null, provisional: false, withdrawn: false, delivery: null, error: null, opId: null, pastedAt: null });
    store.conversations.setCheckpoint({ sessionId: 's1', transcript: 'a', offset: 1, lastUuid: null, lastAt: null });
    store.conversations.setState({ id: 'st1', sessionId: 's1', workItemId: item.id, replyId: 'r1', at: 1, headline: 'x', body: null });
    store.conversations.setState({ id: 'stage-1', sessionId: null, workItemId: item.id, replyId: null, at: 1, headline: 'x', body: null });
    // A ticket has one work item that is not done.
    store.work.updateWorkItem(item.id, { status: 'done', doneAt: 1, doneReason: 'operator' });
    const other = store.work.insertWorkItem({ ticketId: ticket.id, playbook: null, status: 'running', createdAt: 0 } as never);
    store.sessions.insertSession({ id: 's9', workItemId: other.id, kind: 'task', provider: 'claude', nativeSessionId: null, shortId: null, cwd: 'D:/w', state: 'running', stateAt: 0, stateDetail: null, outcome: null, outcomeDetail: null, startedAt: 0, endedAt: null, released: false, releasing: false, question: null, reports: [], retiredIds: [] });
    store.conversations.setState({ id: 'st2', sessionId: 's9', workItemId: other.id, replyId: 'r9', at: 1, headline: 'y', body: null });
    store.deleteWorkItem(item.id);

    expect(store.conversations.conversation('s1', null, 10).items).toEqual([]);
    expect(store.conversations.checkpoint('s1')).toBeNull();
    expect(store.conversations.latestState('s1')).toBeNull();
    expect(store.conversations.state('stage-1')).toBeNull();
    expect(store.conversations.latestState('s9')?.id).toBe('st2');
  });

  it('keeps a typed message with its delivery and opId, finds those still awaiting the transcript, and lists open ones after a restart', () => {
    const store = migrated.open();
    storeOwners(store, [1, 2], { s1: 1, s2: 2, s9: 2 });
    const typed = { sessionId: 's1', workItemId: 1, origin: 'typed' as const, transcriptUuid: null, error: null, pastedAt: 1, provisional: true, withdrawn: false };

    store.conversations.addMessage({ ...typed, id: 'm1', at: 1, text: 'one', delivery: 'open', opId: 'op1', launch: 'launch-1' });
    store.conversations.addMessage({ ...typed, id: 'm2', at: 2, text: 'two', delivery: 'not-sent', opId: 'op2', error: 'The session has ended.' });
    store.conversations.addMessage({ ...typed, id: 'm3', at: 3, text: 'three', delivery: 'sent', opId: 'op3' });
    store.conversations.addMessage({ ...typed, id: 'm4', at: 4, text: 'four', delivery: 'sent', opId: 'op4', transcriptUuid: 'u4' });
    store.conversations.addMessage({ ...typed, id: 'm5', at: 5, text: 'five', delivery: 'open', opId: 'op5', sessionId: 's2' });
    store.conversations.addMessage({ ...typed, id: 'm6', at: 6, text: 'six', delivery: 'open', opId: 'op6', pastedAt: null });

    expect(store.conversations.messageByOpId('s1', 'op2')).toMatchObject({ id: 'm2', delivery: 'not-sent', error: 'The session has ended.' });
    expect(store.conversations.messageByOpId('s1', 'nope')).toBeNull();
    // A message that was not sent can be removed.
    store.conversations.deleteMessage('m2');
    expect(store.conversations.message('m2')).toBeNull();
    store.conversations.addMessage({ ...typed, id: 'm2', at: 2, text: 'two', delivery: 'not-sent', opId: 'op2', error: 'The session has ended.' });
    // An opId is looked up within its session.
    expect(store.conversations.messageByOpId('s1', 'op5')).toBeNull();
    expect(store.conversations.messageByOpId('s2', 'op5')).toMatchObject({ id: 'm5' });
    // m6 waits to be pasted, so no transcript entry can be its yet.
    expect(store.conversations.typedAwaitingTranscript('s1').map((one) => one.id)).toEqual(['m1', 'm3']);
    store.conversations.updateMessage('m3', { delivery: 'sent', transcriptUuid: 'u3' });
    expect(store.conversations.message('m3')).toMatchObject({ delivery: 'sent', transcriptUuid: 'u3', error: null });
    expect(store.conversations.typedAwaitingTranscript('s1').map((one) => one.id)).toEqual(['m1']);
    // The server settles these itself, so listing them changes nothing.
    expect(store.conversations.openMessages().map((one) => [one.id, one.delivery, one.pastedAt, one.launch])).toEqual([['m1', 'open', 1, 'launch-1'], ['m5', 'open', 1, null], ['m6', 'open', null, null]]);
    expect(store.conversations.openMessages()).toHaveLength(3);
  });

  it('counts unread replies the timeline shows and the latest status, and marks each seen on its own', () => {
    const store = migrated.open();
    storeOwners(store, [1, 2], { s1: 1, s2: 2, s9: 2 });

    store.conversations.addReply(reply('r1', 1));
    store.conversations.addReply(reply('r2', 2));
    // Neither a withdrawn screen copy, a rewritten reply, a status-only reply, a note nor another session's reply counts.
    store.conversations.addReply(reply('gone', 3, { source: 'screen', withdrawn: true }));
    store.conversations.addReply(reply('old', 4, { rewrittenBy: 'new' }));
    store.conversations.addReply(reply('new', 5, { replaces: 'old' }));
    store.conversations.addReply(reply('only-status', 6, { opening: '' }));
    store.conversations.addReply(reply('note', 7, { kind: 'note' }));
    store.conversations.addReply(reply('aside', 8, { kind: 'aside' }));
    store.conversations.addReply(reply('theirs', 9, { sessionId: 's2' }));
    expect(store.conversations.unreadCount('s1')).toBe(4);
    expect(store.conversations.reply('r1')?.seenAt).toBeNull();

    // Only the latest state counts; one that a newer state replaced no longer shows.
    store.conversations.setState({ id: 'st1', sessionId: 's1', workItemId: 1, replyId: 'r1', at: 1, headline: 'one', body: 'one' });
    store.conversations.setState({ id: 'st2', sessionId: 's1', workItemId: 1, replyId: 'r2', at: 2, headline: 'two', body: 'two' });
    expect(store.conversations.unreadCount('s1')).toBe(5);

    // Marking one leaves the earlier ones unread, and a second mark keeps the first time.
    expect(store.conversations.markSeen('s1', ['r2', 'st2', 'r2'], 50)).toEqual({ replies: ['r2'], states: ['st2'] });
    expect(store.conversations.reply('r2')?.seenAt).toBe(50);
    expect(store.conversations.reply('r1')?.seenAt).toBeNull();
    expect(store.conversations.state('st2')?.seenAt).toBe(50);
    expect(store.conversations.unreadCount('s1')).toBe(3);
    expect(store.conversations.markSeen('s1', ['r2'], 60)).toEqual({ replies: [], states: [] });
    expect(store.conversations.reply('r2')?.seenAt).toBe(50);
    // A later line that changes only the headline keeps the state seen; one that changes the body marks it unread again.
    store.conversations.setState({ id: 'st2', sessionId: 's1', workItemId: 1, replyId: 'r2', at: 2, headline: 'two, longer', body: 'two' });
    expect(store.conversations.state('st2')).toMatchObject({ headline: 'two, longer', seenAt: 50 });
    store.conversations.setState({ id: 'st2', sessionId: 's1', workItemId: 1, replyId: 'r2', at: 2, headline: 'two, longer', body: 'two, more' });
    expect(store.conversations.state('st2')?.seenAt).toBeNull();
    // Nor does a headline-only line clear a body still unread.
    store.conversations.setState({ id: 'st2', sessionId: 's1', workItemId: 1, replyId: 'r2', at: 2, headline: 'two, again', body: 'two, more' });
    expect(store.conversations.state('st2')?.seenAt).toBeNull();
    expect(store.conversations.unreadCount('s1')).toBe(4);
    store.conversations.markSeen('s1', ['st2'], 55);

    // A new state is unread only with a body unlike the latest one's: a headline alone, as from a stage report, or the same body is stored seen.
    store.conversations.setState({ id: 'st3', sessionId: 's1', workItemId: 1, replyId: null, at: 3, headline: 'three', body: null });
    store.conversations.setState({ id: 'st4', sessionId: 's1', workItemId: 1, replyId: 'r4', at: 4, headline: 'four', body: null });
    expect(store.conversations.state('st3')?.seenAt).toBe(3);
    store.conversations.setState({ id: 'st5', sessionId: 's1', workItemId: 1, replyId: 'r5', at: 5, headline: 'five', body: 'two, more' });
    expect(store.conversations.state('st5')?.seenAt).toBe(5);
    expect(store.conversations.unreadCount('s1')).toBe(3);

    // Another session's item, or an unknown ID, marks nothing.
    expect(store.conversations.markSeen('s1', ['r1', 'theirs'], 70)).toBeNull();
    expect(store.conversations.markSeen('s1', ['r1', 'nope'], 70)).toBeNull();
    expect(store.conversations.reply('r1')?.seenAt).toBeNull();
    expect(store.conversations.markSeen('s1', [], 70)).toEqual({ replies: [], states: [] });
    expect(store.conversations.unreadCount('nobody')).toBe(0);
  });

  it('counts the replies and statuses from before unread was kept as seen', () => {
    const dir = mkdtempSync(join(tmpdir(), 'store-seen-'));

    dirs.push(dir);

    const path = join(dir, 'switchboard.db');
    const db = legacyDb(path);

    // The schema as it was before seenAt, with a reply and a status.
    const before = MIGRATIONS.findIndex((migration) => migration.includes('ADD COLUMN seenAt'));

    db.exec('BEGIN');
    for (const migration of MIGRATIONS.slice(0, before)) {
      db.exec(migration);
    }
    db.exec(`PRAGMA user_version = ${before}`);
    db.exec(ownersSql([1], { s1: 1 }));
    db.exec("INSERT INTO replies (ord, id, sessionId, workItemId, at, kind, answers, opening, source, replaces, rewrittenBy, withdrawn, transcriptUuid) VALUES (1, 'r1', 's1', 1, 10, 'reply', NULL, 'Old.', 'transcript', NULL, NULL, 0, NULL)");
    db.exec("INSERT INTO statuses (id, sessionId, workItemId, replyId, at, markdown) VALUES ('st1', 's1', 1, 'r1', 10, 'Old.')");
    db.exec('COMMIT');
    db.close();

    const store = Store.open(path);

    expect(store.conversations.reply('r1')?.seenAt).toBe(10);
    expect(store.conversations.state('st1')).toMatchObject({ headline: 'Old.', body: null, seenAt: 10 });
    expect(store.conversations.unreadCount('s1')).toBe(0);
    store.close();
  });

  it("turns statuses and work items' stages into states, keeping each session's order", () => {
    const dir = mkdtempSync(join(tmpdir(), 'store-states-'));

    dirs.push(dir);

    const path = join(dir, 'switchboard.db');
    const db = legacyDb(path);
    const before = MIGRATIONS.findIndex((migration) => migration.includes('CREATE TABLE states'));

    db.exec('BEGIN');
    for (const migration of MIGRATIONS.slice(0, before)) {
      db.exec(migration);
    }
    db.exec(`PRAGMA user_version = ${before}`);
    db.exec("INSERT INTO tickets (id, source, sourceKey, title, url, assigned, pool, snoozed, repoRoot) VALUES (1, 'adhoc', '1', 't', '', 1, 0, 0, ''), (2, 'adhoc', '2', 't', '', 1, 0, 0, ''), (3, 'adhoc', '3', 't', '', 1, 0, 0, ''), (4, 'adhoc', '4', 't', '', 1, 0, 0, '')");
    const item = (id: number, stage: string | null, stageAt: number | null) =>
      db.prepare("INSERT INTO workItems (id, ticketId, playbook, status, stage, stageAt, createdAt, statusAt) VALUES (?, ?, NULL, 'running', ?, ?, 0, 5)").run(id, id, stage, stageAt);
    // 1: a stage newer than its status; 2: a stage older than its status; 3: a stage with no time and no status; 4: no stage.
    item(1, '2/5 fixing tests', 300);
    item(2, 'old stage', 50);
    item(3, '  ', null);
    item(4, null, null);
    db.prepare('UPDATE workItems SET stage = ? WHERE id = 3').run('reviewing');
    db.exec("INSERT INTO sessions (id, workItemId, kind, provider, cwd, state, stateAt, startedAt, released) VALUES ('s1', 1, 'task', 'claude', 'D:/w', 'ended', 0, 0, 1), ('s2', 2, 'task', 'claude', 'D:/w', 'ended', 0, 0, 1)");
    const status = (id: string, workItemId: number, at: number, markdown: string, seenAt: number | null) =>
      db.prepare('INSERT INTO statuses (id, sessionId, workItemId, replyId, at, markdown, seenAt) VALUES (?, ?, ?, ?, ?, ?, ?)').run(id, `s${workItemId}`, workItemId, `r-${id}`, at, markdown, seenAt);
    // Read out of time order: the one read last stays the latest.
    status('st-a', 1, 200, '## **Where it stands**\n\n- one\n- two', null);
    status('st-b', 1, 100, 'Single line', 100);
    status('st-c', 2, 100, '\n\n- Bullet headline\r\nrest', null);
    db.exec('COMMIT');
    db.close();

    const store = Store.open(path);

    expect(store.conversations.state('st-a')).toEqual({ id: 'st-a', sessionId: 's1', workItemId: 1, replyId: 'r-st-a', at: 200, headline: 'Where it stands', body: '- one\n- two', turnEnded: true, seenAt: null });
    expect(store.conversations.state('st-b')).toMatchObject({ headline: 'Single line', body: null, seenAt: 100 });
    expect(store.conversations.state('st-c')).toMatchObject({ headline: 'Bullet headline', body: 'rest' });
    expect(store.conversations.latestState('s1')?.id).toBe('st-b');
    // A stage newer than the work item's newest status is kept with no session, seen and turn-ended; an older one is dropped.
    expect(store.conversations.workItemState(1)).toEqual({ id: 'stage-1', sessionId: null, workItemId: 1, replyId: null, at: 300, headline: '2/5 fixing tests', body: null, turnEnded: true, seenAt: 300 });
    expect(store.conversations.workItemState(2)?.id).toBe('st-c');
    expect(store.conversations.workItemState(3)).toMatchObject({ id: 'stage-3', at: 5, headline: 'reviewing' });
    expect(store.conversations.workItemState(4)).toBeNull();
    // The newest state of many work items at once.
    expect(store.conversations.workItemStatesAmong([4, 3, 2, 1]).map((state) => [state.workItemId, state.id]).sort()).toEqual([[1, 'stage-1'], [2, 'st-c'], [3, 'stage-3']]);
    expect(store.work.workItem(1)).not.toHaveProperty('stage');
    expect(store.conversations.unreadCount('s1')).toBe(0);
    store.close();
  });

  it('counts a typed message left uncertain by an earlier server as sent, keeping its place', () => {
    const dir = mkdtempSync(join(tmpdir(), 'store-uncertain-'));

    dirs.push(dir);

    const path = join(dir, 'switchboard.db');
    const db = legacyDb(path);
    const before = MIGRATIONS.findIndex((migration) => migration.includes("WHERE delivery = 'uncertain'"));

    db.exec('BEGIN');
    for (const migration of MIGRATIONS.slice(0, before)) {
      db.exec(migration);
    }
    db.exec(`PRAGMA user_version = ${before}`);
    db.exec(ownersSql([1], { s1: 1 }));
    db.exec("INSERT INTO messages (ord, id, sessionId, workItemId, at, origin, text, transcriptUuid, provisional, withdrawn, delivery, error, opId, pastedAt) VALUES (1, 'm1', 's1', 1, 10, 'typed', 'Hello', NULL, 0, 0, 'uncertain', 'The transcript does not show the message.', 'op1', 10)");
    db.exec("INSERT INTO messages (ord, id, sessionId, workItemId, at, origin, text, transcriptUuid, provisional, withdrawn, delivery, error, opId, pastedAt) VALUES (2, 'm2', 's1', 1, 11, 'typed', 'Open', NULL, 1, 0, 'open', NULL, 'op2', NULL)");
    db.exec('COMMIT');
    db.close();

    const store = Store.open(path);

    expect(before).toBeGreaterThan(0);
    expect(store.conversations.message('m1')).toMatchObject({ delivery: 'sent', error: null, provisional: false });
    expect(store.conversations.message('m2')).toMatchObject({ delivery: 'open' });
    store.close();
  });

  it('opens a migrated database read-only, refuses writes, and refuses one of another schema version', () => {
    const dir = mkdtempSync(join(tmpdir(), 'store-ro-'));

    dirs.push(dir);

    const path = join(dir, 'switchboard.db');

    migrated.write(path);

    const writer = Store.open(path);

    storeOwners(writer, [1], { s1: 1 });

    writer.conversations.addReply(reply('r1', 1));

    const reader = Store.openReadOnly(path);

    expect(reader.conversations.conversation('s1', null, 5).items).toHaveLength(1);
    expect(() => reader.conversations.addReply(reply('r2', 2))).toThrow(/readonly/i);
    reader.close();
    writer.close();

    const { DatabaseSync } = process.getBuiltinModule('node:sqlite');
    const old = new DatabaseSync(path);

    old.exec(`PRAGMA user_version = ${MIGRATIONS.length - 1}`);
    old.close();
    expect(() => Store.openReadOnly(path)).toThrow(`The database is schema version ${MIGRATIONS.length - 1}, not ${MIGRATIONS.length}.`);
  });
});
