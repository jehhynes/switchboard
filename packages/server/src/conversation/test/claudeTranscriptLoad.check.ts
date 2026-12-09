// How long reading a large transcript backlog holds up the server, generated on disk (mechanics M165): an on-demand check, since it writes 500 MB
// and its times depend on the machine.
import { closeSync, mkdirSync, mkdtempSync, openSync, rmSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { afterEach, expect, it } from 'vitest';
import type { Session } from '@volant/domain/model';
import { ConversationLog } from '../conversationLog.js';
import { ClaudeConversationAdapter, ClaudeTranscripts, heldRecord, projectSlug } from '@volant/claude';
import { migrated } from '../../test/migrated.js';
import { storeOwners } from '../../test/owners.js';

/** The longest the server may be held up by one read of the backlog, against the seconds one read of all of it took (mechanics M165). */
const BLOCK_BOUND_MS = 500;
const BACKLOG_MB = 500;

let dir: string;

afterEach(() => rmSync(dir, { recursive: true, force: true }));

it(`reads a ${BACKLOG_MB} MB backlog to its last reply without holding up other work longer than ${BLOCK_BOUND_MS} ms at a time`, async () => {
  dir = mkdtempSync(join(tmpdir(), 'transcript-backlog-'));
  const store = migrated.open();
  storeOwners(store, [7], { s1: 7 });
  const session: Session = { ...store.sessions.session('s1')!, nativeSessionId: 'native-1', providerRecord: heldRecord(true) };
  const folder = join(dir, 'projects', projectSlug(session.cwd));
  const at = (ms: number): string => new Date(Date.UTC(2026, 11, 5, 12) + ms).toISOString();

  mkdirSync(folder, { recursive: true });
  const fd = openSync(join(folder, 'native-1.jsonl'), 'w');
  // Tool calls, as a long turn writes them: lines the conversation decodes and does not show.
  const call = JSON.stringify({ type: 'assistant', timestamp: at(1), message: { model: 'claude', content: [{ type: 'tool_use', id: 't', name: 'Read', input: { text: 'x'.repeat(1000) } }] } }) + '\n';
  const chunk = call.repeat(Math.floor((1 << 20) / call.length));

  writeSync(fd, JSON.stringify({ type: 'user', uuid: 'u1', timestamp: at(0), message: { content: 'Read everything.' } }) + '\n');
  for (let n = 0; n < BACKLOG_MB; n++) writeSync(fd, chunk);
  writeSync(fd, JSON.stringify({ type: 'assistant', uuid: 'a1', parentUuid: 'u1', timestamp: at(2), message: { id: 'msg-1', model: 'claude', content: [{ type: 'text', text: 'Read it all.' }] } }) + '\n');
  writeSync(fd, JSON.stringify({ type: 'system', subtype: 'turn_duration', timestamp: at(3) }) + '\n');
  closeSync(fd);

  let id = 0;
  const adapter = new ClaudeConversationAdapter(
    {
      store,
      transcripts: new ClaudeTranscripts(join(dir, 'projects')),
      claudeConfig: join(dir, '.claude.json'),
      screen: async () => null,
      input: { reserve: async () => ({ current: () => true, release: () => {} }), write: async () => ({ rev: 0 }), cannotType: () => null },
      now: () => Date.now(),
      newId: () => String(++id),
      log: () => {},
      sessionLog: (session) => new ConversationLog(session.id, session.workItemId, { store: store.conversations, now: () => Date.now(), newId: () => String(++id), log: () => {}, onChange: () => {} }),
    },
    () => {},
  );

  // The longest gap between ticks of a timer while the backlog is read.
  let longest = 0;
  let last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();

    longest = Math.max(longest, now - last);
    last = now;
  }, 5);

  try {
    // What a page or a turn end asks for at once reads one bounded batch before it returns.
    const asked: unknown[] = [];

    for (const ask of [() => adapter.readNow(session), () => adapter.pending(session), () => adapter.commands(session), () => adapter.context(session)]) {
      const start = performance.now();

      asked.push(ask());
      expect(performance.now() - start).toBeLessThan(BLOCK_BOUND_MS);
    }

    expect(asked[1]).toBe(true);
    await asked[2];
    await adapter.poll([session]);
  } finally {
    clearInterval(timer);
    // Printed also when a read the server needs at once fails its bound first.
    longest = Math.max(longest, performance.now() - last);
    console.log(`longest hold: ${Math.round(longest)} ms`);
  }

  expect(longest).toBeLessThan(BLOCK_BOUND_MS);
  expect(store.conversations.conversation('s1', null, 10).items.map((item) => (item.type === 'message' ? item.text : item.opening))).toEqual(['Read everything.', 'Read it all.']);
  expect(adapter.pending(session)).toBe(false);
  adapter.close();
}, 600_000);

it(`stores thousands of short replies without holding up other work longer than ${BLOCK_BOUND_MS} ms at a time`, async () => {
  dir = mkdtempSync(join(tmpdir(), 'transcript-replies-'));
  const store = migrated.open();
  storeOwners(store, [7], { s1: 7 });
  const session: Session = { ...store.sessions.session('s1')!, nativeSessionId: 'native-1', providerRecord: heldRecord(true) };
  const folder = join(dir, 'projects', projectSlug(session.cwd));
  const at = (ms: number): string => new Date(Date.UTC(2026, 11, 5, 12) + ms).toISOString();
  const replies = 6000;

  mkdirSync(folder, { recursive: true });
  const fd = openSync(join(folder, 'native-1.jsonl'), 'w');
  // Each reply a line well under a kilobyte, so one byte-bounded batch would hold all of them.
  writeSync(fd, JSON.stringify({ type: 'user', uuid: 'u', timestamp: at(0), message: { content: 'Count.' } }) + '\n');
  for (let n = 0; n < replies; n++) {
    writeSync(fd, JSON.stringify({ type: 'assistant', uuid: `a${n}`, parentUuid: n === 0 ? 'u' : `a${n - 1}`, timestamp: at(n + 1), message: { id: `msg-${n}`, model: 'claude', content: [{ type: 'text', text: `Reply ${n}.` }] } }) + '\n');
  }
  closeSync(fd);

  let id = 0;
  const adapter = new ClaudeConversationAdapter(
    {
      store,
      transcripts: new ClaudeTranscripts(join(dir, 'projects')),
      claudeConfig: join(dir, '.claude.json'),
      screen: async () => null,
      input: { reserve: async () => ({ current: () => true, release: () => {} }), write: async () => ({ rev: 0 }), cannotType: () => null },
      now: () => Date.now(),
      newId: () => String(++id),
      log: () => {},
      sessionLog: (session) => new ConversationLog(session.id, session.workItemId, { store: store.conversations, now: () => Date.now(), newId: () => String(++id), log: () => {}, onChange: () => {} }),
    },
    () => {},
  );
  let longest = 0;
  let last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();

    longest = Math.max(longest, now - last);
    last = now;
  }, 5);

  try {
    const start = performance.now();

    adapter.readNow(session);
    expect(performance.now() - start).toBeLessThan(BLOCK_BOUND_MS);
    await adapter.poll([session]);
  } finally {
    clearInterval(timer);
    // Printed also when a read the server needs at once fails its bound first.
    longest = Math.max(longest, performance.now() - last);
    console.log(`longest hold: ${Math.round(longest)} ms`);
  }

  expect(longest).toBeLessThan(BLOCK_BOUND_MS);
  expect(store.conversations.conversation('s1', null, 1).items.map((item) => (item.type === 'message' ? item.text : item.opening))).toEqual([`Reply ${replies - 1}.`]);
  adapter.close();
}, 600_000);

it(`rebuilds the reply index after a restart from the transcript's last 8 MB and links replies far down a chain without holding up other work longer than ${BLOCK_BOUND_MS} ms at a time`, async () => {
  dir = mkdtempSync(join(tmpdir(), 'transcript-restart-'));
  const store = migrated.open();
  storeOwners(store, [7], { s1: 7 });
  const session: Session = { ...store.sessions.session('s1')!, nativeSessionId: 'native-1', providerRecord: heldRecord(true) };
  const folder = join(dir, 'projects', projectSlug(session.cwd));
  const path = join(folder, 'native-1.jsonl');
  const at = (ms: number): string => new Date(Date.UTC(2026, 11, 5, 12) + ms).toISOString();
  // A long turn's lines as one parentUuid chain, as Claude Code writes it: short tool calls with a message every 20,000 lines, 100,000 lines in all.
  const lines = 100_000;
  let parent: string | null = null;
  const chain = (entry: Record<string, unknown>): string => {
    const line = JSON.stringify({ ...entry, parentUuid: parent }) + '\n';

    parent = entry['uuid'] as string;
    return line;
  };
  const line = (n: number): string =>
    n % 20_000 === 0
      ? chain({ type: 'user', uuid: `l${n}`, timestamp: at(n), message: { content: `Message ${n}.` } })
      : chain({ type: 'assistant', uuid: `l${n}`, timestamp: at(n), message: { model: 'claude', content: [{ type: 'tool_use', id: `t${n}`, name: 'Read', input: {} }] } });

  mkdirSync(folder, { recursive: true });
  const fd = openSync(path, 'w');
  for (let n = 0; n < lines; n++) writeSync(fd, line(n));
  closeSync(fd);

  let id = 0;
  const adapterOf = (): ClaudeConversationAdapter =>
    new ClaudeConversationAdapter(
      {
        store,
        transcripts: new ClaudeTranscripts(join(dir, 'projects')),
        claudeConfig: join(dir, '.claude.json'),
        screen: async () => null,
        input: { reserve: async () => ({ current: () => true, release: () => {} }), write: async () => ({ rev: 0 }), cannotType: () => null },
        now: () => Date.now(),
        newId: () => String(++id),
        log: () => {},
        sessionLog: (session) => new ConversationLog(session.id, session.workItemId, { store: store.conversations, now: () => Date.now(), newId: () => String(++id), log: () => {}, onChange: () => {} }),
      },
      () => {},
    );
  const before = adapterOf();

  await before.poll([session]);
  before.close();

  // The server restarts, and the turn goes on: a message on a chain of its own, then replies on the turn's chain, which answer the turn's last
  // message only through the rebuilt index.
  const answered = store.conversations.latestMessageId('s1');
  const restarted = adapterOf();
  const more = openSync(path, 'a');
  writeSync(more, JSON.stringify({ type: 'user', uuid: 'aside', parentUuid: null, timestamp: at(lines), message: { content: 'Aside.' } }) + '\n');
  for (let n = 0; n < 1000; n++) {
    writeSync(more, chain({ type: 'assistant', uuid: `r${n}`, timestamp: at(lines + n), message: { id: `msg-r${n}`, model: 'claude', content: [{ type: 'text', text: `Reply ${n}.` }] } }));
  }
  closeSync(more);

  let longest = 0;
  let last = performance.now();
  const timer = setInterval(() => {
    const now = performance.now();

    longest = Math.max(longest, now - last);
    last = now;
  }, 5);

  try {
    const start = performance.now();

    restarted.readNow(session);
    expect(performance.now() - start).toBeLessThan(BLOCK_BOUND_MS);
    await restarted.poll([session]);
  } finally {
    clearInterval(timer);
    // Printed also when a read the server needs at once fails its bound first.
    longest = Math.max(longest, performance.now() - last);
    console.log(`longest hold: ${Math.round(longest)} ms`);
  }

  expect(longest).toBeLessThan(BLOCK_BOUND_MS);
  expect(store.conversations.latestReplies('s1', 1)[0]).toMatchObject({ opening: 'Reply 999.', answers: answered });
  restarted.close();
}, 600_000);
