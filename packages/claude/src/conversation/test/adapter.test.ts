import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { Session } from '@switchboard/domain/model';
import type { Store } from '@switchboard/core/db/store';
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

const unused = (): never => {
  throw new Error('The adapter used the session log');
};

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
      // These tests read no reply, so the server's log is never used.
      sessionLog: () => ({ lastMessage: null, answers: null, transcriptUuid: null, publish: unused, withdraw: unused, note: unused }),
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
