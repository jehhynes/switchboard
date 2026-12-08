import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { ConversationMessage } from '@switchboard/domain/conversation/conversation';
import type { Session } from '@switchboard/domain/model';
import type { Store } from '@switchboard/core/db/store';
import type { ConversationSink, DeliveryOutcome } from '@switchboard/domain/contract/conversation';
import { AppServerError } from '../../app-server/appServer.js';
import type { AppServer, Json } from '../../app-server/appServer.js';
import type { AppServerRunner } from '../../app-server/appServerRunner.js';
import { CodexConversationAdapter, codexContext, codexParts } from '../adapter.js';
import { threadRecord } from '../../sessions/record.js';

const recorded = JSON.parse(readFileSync(new URL('../../test/fixtures/app-server.json', import.meta.url), 'utf8')) as { user: Json; reply: Json; question: Json };
const START = { model: 'gpt-a', effort: null, approvalPolicy: 'never', approvalsReviewer: 'user', sandbox: 'danger-full-access', network: null, mode: 'default' };

const thread = (patch: Partial<Session> = {}): Session =>
  ({ id: 's1', workItemId: 1, provider: 'codex', providerRecord: threadRecord(null), nativeSessionId: 'thread-1', launchId: 'launch-1', state: 'idle', releasing: false, released: false, cwd: 'D:/git/widgets', ...patch }) as Session;

/**
 * The adapter over a stub app-server whose events the test emits, a stub runner whose history the test sets, and a store of `sessions` and the
 * messages the test adds. Each session's sink records what the adapter wrote.
 */
function setup(sessions: Session[] = [thread()]) {
  const stored = new Map(sessions.map((one) => [one.id, one]));
  const messages = new Map<string, ConversationMessage>();
  const written: string[] = [];
  const logs: string[] = [];
  const titles: string[] = [];
  let changed = 0;
  let now = 1_000;
  let receive = (_event: Json): void => {};
  const appServer = {
    generation: 1,
    listen: (listener: (event: Json) => void) => ((receive = listener), () => {}),
    request: vi.fn(async (_method: string, _params?: Json, _check?: () => string | null): Promise<Json> => ({ data: [] })),
    respond: vi.fn(async () => {}),
  };
  let turns: Json[] = [];
  const runner = {
    startSettings: vi.fn((): typeof START | null => START),
    usageWindows: () => [{ minutes: 300, limit: null, usedPercent: 12, resetsAt: null }],
    subscription: () => 0,
    follow: vi.fn(async (): Promise<Json> => ({ status: { type: 'idle' } })),
    history: vi.fn(async (_threadId: string) => turns),
    restoreInstructions: vi.fn(async () => {}),
    configure: vi.fn(async () => {}),
    send: vi.fn(async (..._args: unknown[]) => {}),
  };
  const store = {
    sessions: { session: (id: string) => stored.get(id) ?? null, sessionByNativeId: (native: string) => [...stored.values()].find((one) => one.nativeSessionId === native) ?? null },
    conversations: {
      openMessages: () => [...messages.values()].filter((one) => one.delivery === 'open' || one.delivery === 'uncertain'),
      message: (id: string) => messages.get(id) ?? null,
      updateMessage: (id: string, patch: Partial<ConversationMessage>) => messages.set(id, { ...messages.get(id)!, ...patch }),
    },
  };
  const sink = (session: Session): ConversationSink => ({
    message: (nativeId, text, _at, clientId) => written.push(`${session.id} message ${nativeId} ${clientId ?? '-'} ${text}`),
    reply: (nativeId, text) => written.push(`${session.id} reply ${nativeId} ${text}`),
    note: (text) => written.push(`${session.id} note ${text}`),
  });
  const adapter = new CodexConversationAdapter({
    appServer: appServer as unknown as AppServer,
    runner: runner as unknown as AppServerRunner,
    store: store as unknown as Store,
    sessionByNativeId: store.sessions.sessionByNativeId,
    sink,
    now: () => now,
    log: (line) => logs.push(line),
    requestsChanged: () => changed++,
    providerTitle: (_workItemId, title) => titles.push(title),
  });
  const message = (id: string, patch: Partial<ConversationMessage> = {}): ConversationMessage => {
    const added = { id, sessionId: 's1', delivery: 'open', pastedAt: null, provisional: true, ...patch } as ConversationMessage;

    messages.set(id, added);
    return added;
  };
  const send = (session: Session, sent: ConversationMessage, text: string, guard: { check?: () => string | null; command?: boolean } = {}) =>
    new Promise<DeliveryOutcome>((done) => adapter.send(session, sent, text, done, { check: guard.check ?? (() => null), reserve: async () => ({ current: () => true, release: () => {} }), ...(guard.command === undefined ? {} : { command: guard.command }) }));

  return { adapter, appServer, runner, stored, messages, written, logs, titles, message, send, changed: () => changed, emit: (event: Json) => receive(event), turns: (value: Json[]) => (turns = value), advance: (ms: number) => (now += ms) };
}

const userItem = (recorded.user['params'] as Json)['item'] as Json;
const replyItem = (recorded.reply['params'] as Json)['item'] as Json;

describe("Codex's conversation adapter (architecture.md § Codex runner)", () => {
  it("serves app-server threads, takes a dictated message's text as written, and offers /compact and the enabled skills after a poll", async () => {
    const c = setup();

    c.appServer.request.mockImplementation(async (method) => (method === 'skills/list' ? { data: [{ skills: [{ name: 'review', description: 'Review the change', path: 'D:/skills/review', enabled: true }, { name: 'off', path: 'D:/skills/off', enabled: false }] }] } : {}));
    expect(c.adapter.supports(thread())).toBe(true);
    expect(c.adapter.supports(thread({ providerRecord: null }))).toBe(false);
    expect(c.adapter.pasteText('/compact & go')).toBe('/compact & go');
    await c.adapter.poll([thread()]);
    expect(c.adapter.commands(thread())).toEqual([{ name: 'compact', description: 'Compact the conversation' }, { name: 'review', description: 'Review the change' }]);
  });

  it("imports a followed thread's history once through its sink, forwards its name, and skips a thread that is starting, ended, releasing or has none", async () => {
    const c = setup([thread(), thread({ id: 's2', nativeSessionId: null }), thread({ id: 's3', nativeSessionId: 'thread-3', state: 'starting' }), thread({ id: 's4', nativeSessionId: 'thread-4', state: 'ended' }), thread({ id: 's5', nativeSessionId: 'thread-5', releasing: true })]);

    c.runner.follow.mockResolvedValue({ name: 'Investigate startup failure', status: { type: 'idle' } });
    c.turns([{ startedAt: 1, items: [userItem, replyItem] }]);
    await c.adapter.poll([...c.stored.values()]);
    await c.adapter.poll([...c.stored.values()]);

    expect(c.runner.follow).toHaveBeenCalledTimes(1);
    expect(c.written).toEqual(['s1 message native-message client-1 Run Start-Sleep -Seconds 12 in the shell, then reply OSPREY. Do not read any files.', 's1 reply native-reply OSPREY HERON']);
    expect(c.titles).toEqual(['Investigate startup failure']);
    expect(c.runner.restoreInstructions).toHaveBeenCalledTimes(1);
  });

  it('holds a live item back until the thread is followed, then writes it after the history', async () => {
    const c = setup();

    c.emit(recorded.reply);
    expect(c.adapter.pending(thread())).toBe(true);
    expect(c.written).toEqual([]);
    c.turns([{ startedAt: 1, items: [userItem] }]);
    await c.adapter.catchUp(thread());
    expect(c.written.map((line) => line.split(' ').slice(0, 3).join(' '))).toEqual(['s1 message native-message', 's1 reply native-reply']);
    expect(c.adapter.pending(thread())).toBe(false);
  });

  it("reads a thread with no turn yet as empty, and says why a thread it cannot read takes no message, logging that once", async () => {
    const c = setup();

    c.runner.follow.mockRejectedValueOnce(new AppServerError('thread not materialized yet', true));
    await c.adapter.poll([thread()]);
    expect(c.adapter.cannotSend(thread())).toBeNull();

    c.runner.follow.mockRejectedValue(new Error('closed'));
    c.advance(6_000);
    await c.adapter.poll([thread()]);
    c.advance(6_000);
    await c.adapter.poll([thread()]);
    expect(c.adapter.cannotSend(thread())).toBe('Codex conversation unavailable: Error: closed');
    expect(c.logs).toEqual(['Codex conversation unavailable: Error: closed']);
  });

  it("lists a question or approval of the current connection's generation with its decisions' labels, answers it with a valid answer only, and drops it once resolved", async () => {
    const c = setup();

    c.emit(recorded.question);
    c.emit({ method: 'item/commandExecution/requestApproval', id: 4, params: { threadId: 'thread-1', command: 'npm test', availableDecisions: ['accept', 'acceptForSession', 'decline', 'cancel', 'later'] } });
    c.emit({ method: 'mcpServer/elicitation/request', id: 5, params: { threadId: 'thread-1', reason: 'Choose in terminal' } });
    const [question, permission, other] = c.adapter.requests(thread());

    expect([question?.kind, permission?.kind, other?.kind]).toEqual(['question', 'permission', 'unsupported']);
    expect(permission).toMatchObject({
      shape: 'request',
      id: '1:4',
      title: 'npm test',
      // A decision Codex adds later shows by its own name.
      decisions: [{ id: 'accept', label: 'Allow once' }, { id: 'acceptForSession', label: 'Allow for this session' }, { id: 'decline', label: 'Deny' }, { id: 'cancel', label: 'Cancel' }, { id: 'later', label: 'later' }],
    });
    await expect(c.adapter.answer(thread(), permission!.id, 'always')).rejects.toThrow('Choose one of the offered decisions.');
    await expect(c.adapter.answer(thread(), question!.id, {})).rejects.toThrow('Answer every question.');
    await expect(c.adapter.answer(thread(), other!.id, 'x')).rejects.toThrow('Answer this Codex request in its terminal.');
    await c.adapter.answer(thread(), permission!.id, 'accept');
    expect(c.appServer.respond).toHaveBeenCalledWith(4, { decision: 'accept' });
    await expect(c.adapter.answer(thread(), permission!.id, 'accept')).rejects.toThrow('This Codex request is no longer pending.');

    c.emit({ method: 'serverRequest/resolved', params: { threadId: 'thread-1', requestId: 5 } });
    expect(c.adapter.requests(thread()).map((one) => one.id)).toEqual([question!.id]);
    c.appServer.generation = 2;
    expect(c.adapter.requests(thread())).toEqual([]);
    expect(c.changed()).toBeGreaterThan(0);
  });

  it("measures the thread's context from its token usage, answers its details, and notes a settings change made outside Switchboard and its return", async () => {
    const c = setup();

    // A live item counts once the thread is followed.
    await c.adapter.catchUp(thread());
    const settings = (model: string) => ({ method: 'thread/settings/updated', params: { threadId: 'thread-1', threadSettings: { model, effort: 'high', approvalPolicy: 'never', approvalsReviewer: 'user', sandboxPolicy: { type: 'dangerFullAccess' } } } });

    expect(c.adapter.context(thread())).toBeNull();
    c.emit({ method: 'thread/tokenUsage/updated', params: { threadId: 'thread-1', tokenUsage: { modelContextWindow: 258_400, last: { totalTokens: 62_000, inputTokens: 60_000, cachedInputTokens: 50_000, outputTokens: 2_000, reasoningOutputTokens: 500 } } } });
    c.emit({ method: 'item/completed', params: { threadId: 'thread-1', item: { id: 'c1', type: 'contextCompaction', completedAtMs: 5_000 } } });
    c.emit(settings('gpt-b'));
    c.emit(settings('gpt-a'));

    expect(c.adapter.context(thread())).toEqual({ used: 62_000, window: 258_400, compactAt: null, model: null });
    expect(c.adapter.details(thread())).toEqual({ provider: 'codex', model: 'gpt-a', effort: 'high', parts: { cacheRead: 50_000, cacheWrite: null, input: 10_000, output: 2_000, reasoning: 500 }, compacted: { at: 5_000, trigger: null }, windows: [{ minutes: 300, limit: null, usedPercent: 12, resetsAt: null }], usageNote: expect.any(String) as string });
    expect(c.written).toEqual([
      's1 note The session\'s Codex settings changed outside Switchboard: model gpt-b (started with gpt-a). Every later turn uses them, messages sent from here included.',
      's1 note The session\'s Codex settings are back to those Switchboard started it with.',
    ]);
  });

  it('sends a message by its ID, a skill as its attachment and /compact as a compaction, and refuses an unknown skill or a releasing session', async () => {
    const c = setup();

    c.appServer.request.mockImplementation(async (method) => (method === 'skills/list' ? { data: [{ skills: [{ name: 'review', path: 'D:/skills/review', enabled: true }] }] } : {}));
    await c.adapter.poll([thread()]);

    expect(await c.send(thread(), c.message('m1'), 'hello')).toEqual({ delivery: 'sent' });
    expect(c.runner.send).toHaveBeenLastCalledWith('thread-1', 'm1', 'hello', [], undefined, expect.any(Function));
    expect(c.messages.get('m1')?.pastedAt).toBe(1_000);
    expect(await c.send(thread(), c.message('m2'), '/review the diff', { command: true })).toEqual({ delivery: 'sent' });
    expect(c.runner.send).toHaveBeenLastCalledWith('thread-1', 'm2', '$review the diff', [{ type: 'skill', name: 'review', path: 'D:/skills/review' }], undefined, expect.any(Function));
    expect(await c.send(thread(), c.message('m3'), '/compact', { command: true })).toEqual({ delivery: 'sent' });
    expect(c.appServer.request).toHaveBeenLastCalledWith('thread/compact/start', { threadId: 'thread-1' }, expect.any(Function));
    expect(c.messages.get('m3')?.provisional).toBe(false);
    expect(await c.send(thread(), c.message('m4'), '/nope', { command: true })).toEqual({ delivery: 'not-sent', error: 'Codex does not offer /nope here.' });
    expect(await c.send(thread(), c.message('m5'), 'hi', { check: () => 'The session has ended.' })).toEqual({ delivery: 'not-sent', error: 'The session has ended.' });
    c.stored.set('s1', thread({ releasing: true }));
    expect(await c.send(thread(), c.message('m6'), 'hi')).toEqual({ delivery: 'not-sent', error: 'This session is being released. Open it again before sending.' });
    expect(c.runner.send).toHaveBeenCalledTimes(2);
  });

  it("settles a send whose answer was lost from the thread's history, and leaves it uncertain when the history does not have it", async () => {
    const c = setup();
    const confirmed = { ...userItem, clientId: 'm2' };

    c.runner.send.mockRejectedValueOnce(new AppServerError('Codex refused the turn.', true));
    expect(await c.send(thread(), c.message('m1'), 'hello')).toEqual({ delivery: 'not-sent', error: 'Codex refused the turn.' });

    // The service stores a history item that carries the message's client ID as its delivery.
    c.runner.send.mockRejectedValueOnce(new Error('lost connection'));
    c.runner.history.mockImplementationOnce(async () => {
      c.messages.set('m2', { ...c.messages.get('m2')!, delivery: 'sent' });
      return [{ startedAt: 1, items: [confirmed] }];
    });
    expect(await c.send(thread(), c.message('m2'), 'hello')).toEqual({ delivery: 'sent' });
    expect(c.written).toEqual([`s1 message native-message m2 ${(userItem['content'] as Json[])[0]!['text'] as string}`]);

    c.runner.send.mockRejectedValueOnce(new Error('lost connection'));
    expect(await c.send(thread(), c.message('m3'), 'hello')).toEqual({ delivery: 'uncertain', error: 'Codex did not confirm delivery. Switchboard will check its history; check the terminal before resending.' });

    // A message a stopped server left before writing it was never sent; one it may have written is settled the same way.
    const restarted = await new Promise<DeliveryOutcome>((done) => c.adapter.resolve(c.message('m4'), 'x', done, { check: () => null, reserve: async () => ({ current: () => true, release: () => {} }) }));
    const left = await new Promise<DeliveryOutcome>((done) => c.adapter.resolve(c.message('m5', { pastedAt: 900 }), 'x', done, { check: () => null, reserve: async () => ({ current: () => true, release: () => {} }) }));

    expect(restarted).toEqual({ delivery: 'not-sent', error: 'The server restarted before sending the message.' });
    expect(left.delivery).toBe('uncertain');
  });
});

describe("a Codex thread's context (architecture.md § Context meter)", () => {
  it('measures the latest request against the window Codex reports, an unknown or empty window as none, and names no compact threshold', () => {
    expect(codexContext(62_000, 258_400)).toEqual({ used: 62_000, window: 258_400, compactAt: null, model: null });
    expect(codexContext(62_000, 0).window).toBeNull();
    expect(codexContext(62_000, null, 'gpt-b')).toEqual({ used: 62_000, window: null, compactAt: null, model: 'gpt-b' });
  });

  it('takes the cached input out of the input and keeps the reasoning as part of the output, reading a missing or negative count as 0', () => {
    expect(codexParts({ inputTokens: 60_000, cachedInputTokens: 50_000, outputTokens: 2_000, reasoningOutputTokens: 500 })).toEqual({ cacheRead: 50_000, cacheWrite: null, input: 10_000, output: 2_000, reasoning: 500 });
    expect(codexParts({ inputTokens: -1, outputTokens: 'x' })).toEqual({ cacheRead: 0, cacheWrite: null, input: 0, output: 0, reasoning: 0 });
  });
});
