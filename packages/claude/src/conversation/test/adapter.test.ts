import { appendFileSync, mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Session, Store } from '@switchboard/core';
import { ConversationLog } from '@switchboard/conversation';
import { ClaudeConversationAdapter } from '../adapter.js';
import type { ClaudeConversationDeps } from '../adapter.js';
import { ClaudeTranscripts } from '../../transcript/file.js';
import { projectSlug } from '../../sessions/transcript.js';
import { heldRecord } from '../../sessions/record.js';
import { migrated } from '../../test/migrated.js';

let dir: string;
let store: Store;
let folder: string;
let titles: string[];
let logs: string[];

const at = (ms: number): string => new Date(Date.UTC(2026, 11, 5, 12) + ms).toISOString();
const user = (uuid: string, text: string, ms: number): string => JSON.stringify({ type: 'user', uuid, timestamp: at(ms), message: { content: text } }) + '\n';
const reply = (uuid: string, parent: string, text: string, ms: number): string =>
  JSON.stringify({ type: 'assistant', uuid, parentUuid: parent, timestamp: at(ms), message: { id: `msg-${uuid}`, model: 'claude', content: [{ type: 'text', text }] } }) + '\n';
const call = (ms: number): string => JSON.stringify({ type: 'assistant', timestamp: at(ms), message: { model: 'claude', content: [{ type: 'tool_use', id: 't', name: 'Read', input: {} }] } }) + '\n';

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'claude-adapter-'));
  store = migrated.open();
  const ticket = store.work.insertTicket({ source: 'adhoc', sourceKey: 'owner', ref: '#owner', sourceId: null, title: 'Owner', url: '', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' });

  store.work.insertWorkItem({ ticketId: ticket.id, status: 'running', createdAt: 1, interactive: true } as never);
  store.sessions.insertSession({ id: 's1', workItemId: 1, kind: 'task', provider: 'claude', nativeSessionId: 'native-1', shortId: null, cwd: 'D:/acme', state: 'running', stateAt: 1, stateDetail: null, outcome: null, outcomeDetail: null, startedAt: 1, endedAt: null, released: false, releasing: false, question: null, reports: [], retiredIds: [], providerRecord: heldRecord(true) });
  folder = join(dir, 'projects', projectSlug('D:/acme'));
  mkdirSync(folder, { recursive: true });
  titles = [];
  logs = [];
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** An adapter reading transcripts in batches of `batchBytes`, with a screen read the test may hold. */
function adapter(batchBytes: number, screen: ClaudeConversationDeps['screen'] = async () => null): ClaudeConversationAdapter {
  let id = 0;

  return new ClaudeConversationAdapter(
    {
      store,
      transcripts: new ClaudeTranscripts(join(dir, 'projects'), batchBytes),
      claudeConfig: join(dir, '.claude.json'),
      screen,
      input: { reserve: async () => ({ current: () => true, release: () => {} }), write: async () => ({ rev: 0 }), cannotType: () => null },
      now: () => Date.now(),
      newId: () => String(++id),
      providerTitle: (_workItemId, title) => titles.push(title),
      log: (line) => logs.push(line),
      sessionLog: (session) => new ConversationLog(session.id, session.workItemId, { store: store.conversations, now: () => Date.now(), newId: () => String(++id), log: (line) => logs.push(line), onChange: () => {} }),
    },
    () => {},
  );
}

const texts = (): string[] => store.conversations.conversation('s1', null, 10).items.map((item) => (item.type === 'message' ? item.text : item.opening));
const session = (): Session => store.sessions.session('s1')!;

it("hears an ended session's title written after the lines its conversation read before a restart", async () => {
  const path = join(folder, 'native-1.jsonl');

  writeFileSync(path, user('u1', 'Hello.', 0) + Array.from({ length: 10 }, (_, n) => call(n + 1)).join('') + JSON.stringify({ type: 'custom-title', customTitle: 'Renamed' }) + '\n');
  // The conversation read the whole file before the restart; Claude Code's titles are read from the start.
  store.conversations.setCheckpoint({ sessionId: 's1', transcript: path, offset: statSync(path).size, lastUuid: null, lastAt: null });
  store.sessions.updateSession('s1', { state: 'ended' });
  const reading = adapter(256);

  reading.readEnded(session());
  await reading.poll([]);

  expect(titles).toEqual(['Renamed']);
  reading.close();
});

it("stops reading a session's old transcript once it moves to a Claude session whose transcript is not written yet", () => {
  writeFileSync(join(folder, 'native-1.jsonl'), user('u1', 'First.', 0));
  const reading = adapter(64 * 1024);

  reading.readNow(session());
  store.sessions.updateSession('s1', { nativeSessionId: 'native-2' });
  appendFileSync(join(folder, 'native-1.jsonl'), user('u2', 'Old file.', 1));
  reading.readNow(session());
  writeFileSync(join(folder, 'native-2.jsonl'), user('u3', 'Second.', 2));
  reading.readNow(session());

  expect(logs.filter((line) => line.includes('read failed'))).toEqual([]);
  expect(texts()).toEqual(['First.', 'Second.']);
  reading.close();
});

it('stores nothing after it is closed while a poll waits for the screen', async () => {
  writeFileSync(join(folder, 'native-1.jsonl'), user('u1', 'Hello.', 0) + reply('a1', 'u1', 'Hi.', 1));
  let draw: (value: null) => void = () => {};
  const reading = adapter(64 * 1024, () => new Promise((resolve) => (draw = resolve)));

  const polled = reading.poll([session()]);

  reading.close();
  draw(null);
  await polled;

  expect(texts()).toEqual([]);
  expect(store.conversations.checkpoint('s1')).toBeNull();
});

it('keeps reading the new transcript when the session moves to it while a poll reads the old one', async () => {
  writeFileSync(join(folder, 'native-1.jsonl'), user('u1', 'Old.', 0) + Array.from({ length: 30 }, (_, n) => call(n + 1)).join(''));
  const reading = adapter(256);
  const polled = reading.poll([session()]);

  // The poll has read one batch of the old transcript and lets other work run.
  await new Promise((resolve) => setImmediate(resolve));
  store.sessions.updateSession('s1', { nativeSessionId: 'native-2' });
  writeFileSync(join(folder, 'native-2.jsonl'), user('u2', 'New.', 100));
  reading.readNow(session());
  await polled;

  expect(store.conversations.checkpoint('s1')?.transcript).toMatch(/native-2\.jsonl$/);
  expect(texts()).toContain('New.');
  reading.close();
});

it('stores an entry on the next read after a store write for it failed', () => {
  writeFileSync(join(folder, 'native-1.jsonl'), user('u1', 'Hello.', 0));
  const reading = adapter(64 * 1024);
  const add = vi.spyOn(store.conversations, 'addMessage').mockImplementationOnce(() => {
    throw new Error('database is locked');
  });

  reading.readNow(session());
  expect(texts()).toEqual([]);
  reading.readNow(session());
  add.mockRestore();

  expect(texts()).toEqual(['Hello.']);
  reading.close();
});
