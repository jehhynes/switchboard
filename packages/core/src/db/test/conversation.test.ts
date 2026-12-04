import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ConversationQueries, decodeCheckpoint, decodeDismissal, decodeExternalArtifact, decodeMessage, decodeReply, decodeState } from '../conversation.js';
import type { ConversationMessage, ConversationReply } from '../../conversation/conversation.js';
import type { Session } from '../../model.js';
import { MIGRATIONS } from '../store.js';
import { ownersSql } from './owners.js';

const MESSAGE_ROW = {
  seq: 4,
  ord: 7,
  id: 'm1',
  sessionId: 's1',
  workItemId: 1,
  at: 10,
  origin: 'typed',
  text: 'Port 8080.',
  transcriptUuid: null,
  provisional: 1,
  withdrawn: 0,
  delivery: 'open',
  error: null,
  opId: 'op1',
  pastedAt: 11,
  launch: 'launch-1',
  answers: '[{"replyId":"r1","slug":"port-choice","letters":["B"],"other":"","via":"card"}]',
};

const REPLY_ROW = {
  seq: 2,
  ord: 8,
  id: 'r1',
  sessionId: 's1',
  workItemId: 1,
  at: 12,
  kind: 'reply',
  answers: 'm1',
  opening: 'Done.',
  source: 'transcript',
  replaces: null,
  rewrittenBy: null,
  withdrawn: 0,
  transcriptUuid: 'u1',
  apiMessageId: 'api-1',
  blocks: '[{"uuid":"u1","text":"Done."}]',
  seenAt: null,
  primaryResponse: 'Done.',
};

const STATE_ROW = { seq: 3, id: 'st1', sessionId: 's1', workItemId: 1, replyId: 'r1', at: 12, headline: 'Fixing', body: null, turnEnded: 1, seenAt: 12 };

const message = (id: string, at: number, patch: Partial<ConversationMessage> = {}): Omit<ConversationMessage, 'ord'> => ({
  id, sessionId: 's1', workItemId: 1, at, origin: 'terminal', text: id, transcriptUuid: null, provisional: false, withdrawn: false, delivery: null, error: null, opId: null, pastedAt: null, ...patch,
});

const reply = (id: string, at: number, patch: Partial<ConversationReply> = {}): Omit<ConversationReply, 'ord' | 'seenAt'> => ({
  id, sessionId: 's1', workItemId: 1, at, kind: 'reply', answers: null, opening: id, source: 'transcript', replaces: null, rewrittenBy: null, withdrawn: false, transcriptUuid: null, ...patch,
});

describe('conversation row decoders', () => {
  it('reads a message with its flags and answers, leaving the answers out of one stored without them', () => {
    const { seq: _seq, ...stored } = MESSAGE_ROW;

    expect(decodeMessage(MESSAGE_ROW)).toEqual({ ...stored, provisional: true, withdrawn: false, answers: [{ replyId: 'r1', slug: 'port-choice', letters: ['B'], other: '', via: 'card' }] });
    expect(decodeMessage({ ...MESSAGE_ROW, answers: null })).not.toHaveProperty('answers');
  });

  it('reads a reply, a state, a checkpoint, a dismissal and an external artifact without the columns their models lack', () => {
    expect(decodeReply(REPLY_ROW)).toEqual({ ord: 8, id: 'r1', sessionId: 's1', workItemId: 1, at: 12, kind: 'reply', answers: 'm1', opening: 'Done.', source: 'transcript', replaces: null, rewrittenBy: null, withdrawn: false, transcriptUuid: 'u1', seenAt: null, primaryResponse: 'Done.' });
    expect(decodeState(STATE_ROW)).toEqual({ id: 'st1', sessionId: 's1', workItemId: 1, replyId: 'r1', at: 12, headline: 'Fixing', body: null, turnEnded: true, seenAt: 12 });
    // The page receives states in this key order, as before the decoder.
    expect(Object.keys(decodeState(STATE_ROW))).toEqual(['id', 'sessionId', 'workItemId', 'replyId', 'at', 'headline', 'body', 'seenAt', 'turnEnded']);
    expect(decodeCheckpoint({ sessionId: 's1', transcript: 'D:/acme/s1.jsonl', offset: 40, lastUuid: null, lastAt: 9 })).toEqual({ sessionId: 's1', transcript: 'D:/acme/s1.jsonl', offset: 40, lastUuid: null, lastAt: 9 });
    expect(decodeDismissal({ replyId: 'r1', slug: 'port-choice', at: 20, afterId: null, reportedIn: 'm1' })).toEqual({ replyId: 'r1', slug: 'port-choice', at: 20, afterId: null, reportedIn: 'm1' });
    expect(decodeExternalArtifact({ id: 1, path: 'D:/acme/notes.md', title: null, kind: 'doc', at: 5 })).toEqual({ id: 1, path: 'D:/acme/notes.md', title: null, kind: 'doc', at: 5 });
  });

  it('refuses a row whose column has the wrong type, naming the table and column', () => {
    expect(() => decodeMessage({ ...MESSAGE_ROW, text: null })).toThrow("A messages row's text is not text.");
    expect(() => decodeMessage({ ...MESSAGE_ROW, provisional: 2 })).toThrow("A messages row's provisional is not 0 or 1.");
    expect(() => decodeMessage({ ...MESSAGE_ROW, answers: '[{"replyId":"r1"}]' })).toThrow("A messages row's answers is not a JSON list of answers.");
    expect(() => decodeMessage({ ...MESSAGE_ROW, answers: '[{"replyId":"r1","slug":"port-choice","letters":[],"other":"","via":"card","dismissed":1}]' })).toThrow(
      "A messages row's answers is not a JSON list of answers.",
    );
    expect(() => decodeReply({ ...REPLY_ROW, ord: '8' })).toThrow("A replies row's ord is not a number.");
    expect(() => decodeState({ ...STATE_ROW, headline: null })).toThrow("A states row's headline is not text.");
    expect(() => decodeCheckpoint({ sessionId: 's1', transcript: 'x', offset: null, lastUuid: null, lastAt: null })).toThrow("A checkpoints row's offset is not a number.");
    expect(() => decodeDismissal({ replyId: 'r1', slug: null, at: 20, afterId: null, reportedIn: null })).toThrow("A questionDismissals row's slug is not text.");
    expect(() => decodeExternalArtifact({ id: 1, path: 'x', title: 3, kind: null, at: 5 })).toThrow("An externalArtifacts row's title is not text.");
  });
});

describe('ConversationQueries', () => {
  let db: DatabaseSync;
  /** The sessions the queries are given, by ID. */
  let sessions: Map<string, Pick<Session, 'state' | 'turnAt'>>;
  let conversations: ConversationQueries;

  beforeEach(() => {
    db = new DatabaseSync(':memory:');
    db.exec(MIGRATIONS.join(';'));
    db.exec(ownersSql([1, 2], { s1: 1, s2: 2 }));
    sessions = new Map();
    conversations = new ConversationQueries(db, { session: (id) => (sessions.has(id) ? ({ ...sessions.get(id)! } as Session) : null) });
  });

  afterEach(() => {
    db.close();
  });

  it("keeps a session's conversation in a database given only its connection and its sessions' turns", () => {
    sessions.set('s1', { state: 'running', turnAt: 10_000 });

    conversations.addMessage(message('m1', 10, { origin: 'typed', provisional: true, delivery: 'open', opId: 'op1' }));
    conversations.addReply(reply('r1', 11, { source: 'screen' }));
    conversations.addReply(reply('r2', 12));
    conversations.updateMessage('m1', { provisional: false, delivery: 'sent', transcriptUuid: 'u1' });
    conversations.placeLast('m1');
    conversations.setApiMessage('r2', 'api-2', [{ uuid: 'u2', text: 'r2' }]);
    conversations.setState({ id: 'st1', sessionId: 's1', workItemId: 1, replyId: 'r2', at: 10_001, headline: 'Fixing', body: 'The port.' });
    conversations.setState({ id: 'st0', sessionId: 's1', workItemId: 1, replyId: null, at: 50, headline: 'Earlier', body: null });
    conversations.setCheckpoint({ sessionId: 's1', transcript: 'D:/acme/s1.jsonl', offset: 40, lastUuid: 'u2', lastAt: 12 });

    expect(conversations.conversation('s1', null, 10).items.map((item) => item.id)).toEqual(['r2', 'm1', 'r1']);
    expect(conversations.message('m1')).toMatchObject({ provisional: false, delivery: 'sent', error: null, transcriptUuid: 'u1', launch: null });
    expect(conversations.messageByOpId('s1', 'op1')?.id).toBe('m1');
    expect(conversations.replyOfApiMessage('s1', 'api-2')).toEqual({ replyId: 'r2', blocks: [{ uuid: 'u2', text: 'r2' }] });
    expect(conversations.replyBlocks('s1', 5)).toEqual(['r2']);
    // A state written in the session's turn is current; one written before the turn began is turn-ended.
    expect(conversations.state('st1')).toMatchObject({ turnEnded: false, seenAt: null });
    expect(conversations.state('st0')).toMatchObject({ turnEnded: true, seenAt: 50 });
    expect(conversations.workItemStates(1).map((one) => one.id)).toEqual(['st1', 'st0']);
    expect(conversations.unreadCount('s1')).toBe(2);
    expect(conversations.checkpoint('s1')).toEqual({ sessionId: 's1', transcript: 'D:/acme/s1.jsonl', offset: 40, lastUuid: 'u2', lastAt: 12 });
  });

  it("advances a session's revision on each write to its conversation, and every session's when a work item is deleted", () => {
    conversations.addMessage(message('m1', 10));
    conversations.addMessage(message('m2', 10, { sessionId: 's2', workItemId: 2 }));
    conversations.addExternalArtifact(1, 'D:/acme/notes.md', null, null, 10);
    conversations.addExternalArtifact(2, 'D:/acme/plan.md', null, null, 10);

    const first = conversations.conversationRevision('s1');

    conversations.updateMessage('m1', { at: 11 });
    expect(conversations.conversationRevision('s1')).not.toBe(first);

    const other = conversations.conversationRevision('s2');

    // The work item's rows go through foreign keys; the store then advances every revision.
    db.exec('DELETE FROM workItems WHERE id = 1');
    conversations.forgetDeleted();
    expect(conversations.conversationRevision('s2')).not.toBe(other);
    expect(conversations.message('m1')).toBeNull();
    expect(conversations.externalArtifacts(1)).toEqual([]);
    expect(conversations.message('m2')?.id).toBe('m2');
    expect(conversations.externalArtifacts(2).map((one) => one.path)).toEqual(['D:/acme/plan.md']);
  });

  it('refuses a message or reply field the table has no column for', () => {
    conversations.addMessage(message('m1', 10));

    expect(() => conversations.updateMessage('m1', { colour: 'red' } as Partial<ConversationMessage>)).toThrow('The messages table has no column colour.');
    expect(() => conversations.updateReply('m1', { colour: 'red' } as Partial<ConversationReply>)).toThrow('The replies table has no column colour.');
  });

  it('fails reading a stored row that does not hold its field, rather than returning it', () => {
    conversations.addMessage(message('m1', 10));
    conversations.addReply(reply('r1', 11));
    conversations.setApiMessage('r1', 'api-1', [{ uuid: 'u1', text: 'r1' }]);
    conversations.setQuestionCarry('s1', [{ card: 'reply:r0' }]);

    db.exec("UPDATE messages SET answers = '{}'; UPDATE replies SET blocks = '[{\"uuid\":1}]'; UPDATE questionCarry SET records = '{}'");
    expect(() => conversations.message('m1')).toThrow("A messages row's answers is not a JSON list of answers.");
    expect(() => conversations.conversation('s1', null, 10)).toThrow("A messages row's answers is not a JSON list of answers.");
    expect(() => conversations.replyBlocks('s1', 5)).toThrow("A replies row's blocks is not a JSON list of reply lines.");
    expect(() => conversations.replyOfApiMessage('s1', 'api-1')).toThrow("A replies row's blocks is not a JSON list of reply lines.");
    expect(() => conversations.questionCarry('s1')).toThrow("A questionCarry row's records is not a JSON list.");
  });

  it.each([
    ['messages', 'origin'],
    ['messages', 'delivery'],
    ['replies', 'kind'],
    ['replies', 'source'],
  ])('fails reading a %s row whose %s holds a value outside its type, naming the value', (table, column) => {
    conversations.addMessage(message('m1', 10));
    conversations.addReply(reply('r1', 11));

    db.exec(`UPDATE ${table} SET ${column} = 'paused'`);
    expect(() => (table === 'messages' ? conversations.message('m1') : conversations.reply('r1'))).toThrow(`A ${table} row's ${column} "paused" is not one of `);
  });
});
