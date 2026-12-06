import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fieldDefaults } from '@switchboard/core';
import type { ClassifyInput, Exec, ProviderValues, Session } from '@switchboard/core';
import { CODEX_SETTINGS } from '../settings.js';
import { CODEX, CODEX_MODELS_MS, codexLaunch, codexModelChoices, codexProvider, codexStopTarget, withConfigured } from '../provider.js';
import type { CodexInstructionPorts, CodexReadPorts, CodexRunnerPorts } from '../provider.js';
import type { ThreadResumePorts } from '../app-server/threadResume.js';
import type { CodexStopPorts } from '../app-server/threadStop.js';
import { threadOf, threadRecord } from '../sessions/record.js';
import { isThread } from '../view.js';

/** Codex's own settings, read from a `sessions` object as the server reads them. */
const settings = (model: string, codexPath = 'codex'): ProviderValues => ({ ...fieldDefaults(CODEX_SETTINGS.fields), codexPath, 'codex.model': model });
/** Unused: these tests run no session operation. */
const threads = {} as ThreadResumePorts;
const stops = {} as Omit<CodexStopPorts, 'consoles'>;
const consoles = { ensure: vi.fn(), end: vi.fn(), close: vi.fn(), unended: vi.fn(() => []) };
const reads = {} as CodexReadPorts;
const instructions = {} as CodexInstructionPorts;
/** Codex's runners, given so the provider builds none; unused unless a test passes its own. */
const runners = (given: object = {}) => ({ thread: {}, codexPath: () => 'codex', nodePath: () => 'node', switchboardFolder: tmpdir(), ...given }) as unknown as CodexRunnerPorts;
const INPUT: ClassifyInput = { systemPrompt: 'Classify.', choices: [{ name: 'dev:build', description: 'Build', focus: null }], rates: false, focusIds: [], context: '[ticket] Fix a typo.', model: null, timeoutSeconds: 12, cwd: tmpdir() };

afterEach(() => {
  vi.useRealTimers();
});

describe('model choices (PRD R122)', () => {
  it("lists Codex's models through every page of model/list, without hidden ones, labelled by their display names", async () => {
    const asked: unknown[] = [];
    const pages: Record<string, unknown> = {
      first: { data: [{ id: 'a', model: 'gpt-6.2-sol', displayName: 'GPT-6.2 Sol', hidden: false }, { id: 'h', model: 'gpt-old', displayName: 'Old', hidden: true }], nextCursor: 'two' },
      two: { data: [{ id: 'gpt-mini', model: '', displayName: '' }], nextCursor: null },
    };
    const appServer = { request: async (method: string, params: Record<string, unknown> = {}) => (asked.push([method, params]), pages[(params['cursor'] as string | undefined) ?? 'first'] as never) };

    expect(await codexModelChoices(appServer)).toEqual([{ id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' }, { id: 'gpt-mini', label: 'gpt-mini' }]);
    expect(asked).toEqual([['model/list', {}], ['model/list', { cursor: 'two' }]]);
  });

  it('throws when model/list fails, which leaves the configured Codex model alone', async () => {
    await expect(codexModelChoices({ request: async () => Promise.reject(new Error('unknown method')) })).rejects.toThrow('unknown method');
    expect(withConfigured([], 'gpt-6.2-sol')).toEqual([{ id: 'gpt-6.2-sol', label: 'gpt-6.2-sol' }]);
    expect(withConfigured([{ id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' }], ' gpt-6.2-sol ')).toEqual([{ id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' }]);
    expect(withConfigured([], '')).toEqual([]);
  });
});

describe('codexProvider', () => {
  const list = { data: [{ model: 'gpt-6.2-sol', displayName: 'GPT-6.2 Sol' }] };

  it('asks for the model list once, and again after a failure', async () => {
    const request = vi.fn<(method: string) => Promise<unknown>>().mockRejectedValueOnce(new Error('not ready')).mockResolvedValue(list);
    const provider = codexProvider({ conversation: {} as never, exec: vi.fn<Exec>(), appServer: { request: request as never, close: () => {} }, codexHome: tmpdir(), env: {}, threads, stops, reads, consoles, instructions, runners: runners(), titles: { title: () => null } });

    expect(CODEX.label).toBe('Codex');
    expect(CODEX.icon).toMatch(/^M[0-9.]/);
    expect(await provider.models(settings('gpt-custom'), [])).toEqual({ configured: 'gpt-custom', choices: [{ id: 'gpt-custom', label: 'gpt-custom' }] });
    expect(await provider.models(settings(''), [])).toEqual({ configured: '', choices: [{ id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' }] });
    expect(await provider.models(settings(''), [])).toEqual({ configured: '', choices: [{ id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' }] });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('offers the configured model alone when the list is slow, and the list once it arrives', async () => {
    vi.useFakeTimers();
    let answer: (value: unknown) => void = () => {};
    const request = vi.fn(() => new Promise((done) => (answer = done)));
    const provider = codexProvider({ conversation: {} as never, exec: vi.fn<Exec>(), appServer: { request: request as never, close: () => {} }, codexHome: tmpdir(), env: {}, threads, stops, reads, consoles, instructions, runners: runners(), titles: { title: () => null } });

    const slow = provider.models(settings('gpt-custom'), []);
    await vi.advanceTimersByTimeAsync(CODEX_MODELS_MS);
    expect(await slow).toEqual({ configured: 'gpt-custom', choices: [{ id: 'gpt-custom', label: 'gpt-custom' }] });

    answer(list);
    expect(await provider.models(settings(''), [])).toEqual({ configured: '', choices: [{ id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' }] });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("runs triage with the configured CLI, its environment and Codex's config.toml, and is not available without the CLI", async () => {
    const codexHome = mkdtempSync(join(tmpdir(), 'switchboard-codex-'));

    try {
      writeFileSync(join(codexHome, 'config.toml'), '');
      const exec = vi.fn<Exec>(async (_file, args) => {
        writeFileSync(args[args.indexOf('--output-last-message') + 1]!, '{"playbook":"dev:build"}');
        return { code: 0, stdout: readFileSync(join(import.meta.dirname, 'fixtures/classifier-output.jsonl'), 'utf8'), stderr: '', missing: false, timedOut: false };
      });
      const provider = codexProvider({ conversation: {} as never, exec, appServer: { request: vi.fn() as never, close: () => {} }, codexHome, env: { CODEX_HOME: codexHome }, threads, stops, reads, consoles, instructions, runners: runners(), titles: { title: () => null } });

      expect(await provider.classify(INPUT, settings('', 'custom-codex'))).toMatchObject({ playbook: 'dev:build' });
      expect(exec.mock.calls[0]![0]).toBe('custom-codex');
      expect(exec.mock.calls[0]![2].env).toEqual({ CODEX_HOME: codexHome });
      expect(await provider.available(settings('', join(codexHome, 'missing.exe')))).toBe(false);
    } finally {
      rmSync(codexHome, { recursive: true, force: true });
    }
  });
});

describe('a restart (PRD R43, R107)', () => {
  const stored = (id: string, patch: Partial<Session>): Session => ({ id, provider: 'codex', state: 'starting', shortId: null, ...patch }) as Session;

  it('settles each start a stopped server left through the thread runner, fails one an earlier server made with codex exec, and asks the runner nothing when no thread is starting', async () => {
    const thread = { reconcile: vi.fn(async (asked: Session[]) => asked.map((one) => ({ sessionId: one.id, failed: 'thread' }))) };
    const provider = codexProvider({ conversation: {} as never, exec: vi.fn<Exec>(), appServer: { request: vi.fn() as never, close: () => {} }, codexHome: tmpdir(), env: {}, threads, stops, reads, consoles, instructions, runners: runners({ thread }), titles: { title: () => null } });
    const app = stored('s1', { providerRecord: threadRecord(null) });

    const current = () => true;

    expect(await provider.reconcile([app, stored('s3', { state: 'ended', providerRecord: threadRecord(null) })], current)).toEqual([{ sessionId: 's1', failed: 'thread' }]);
    expect(thread.reconcile).toHaveBeenCalledWith([app], current);
    expect(await provider.reconcile([stored('s3', { state: 'idle', providerRecord: threadRecord(null) })])).toEqual([]);
    expect(thread.reconcile).toHaveBeenCalledTimes(1);
    expect(await provider.reconcile([stored('s4', { providerRecord: null, nativeSessionId: 'exec-thread' })])).toEqual([{ sessionId: 's4', failed: 'The server stopped while the session was starting.' }]);
    expect(thread.reconcile).toHaveBeenCalledTimes(1);
  });
});

describe("reading Codex sessions (PRD R93)", () => {
  const stored = (patch: Partial<Session>): Session => ({ id: 's1', provider: 'codex', state: 'running', nativeSessionId: 'thread-1', ...patch }) as Session;

  it("reads app-server threads through the thread runner and no session an earlier server ran with codex exec, which is then not listed", async () => {
    const thread = { observe: vi.fn(async (asked: Session[]) => ({ sessions: asked.map((one) => ({ sessionId: one.id, state: 'idle' as const, detail: null })) })) };
    const provider = codexProvider({ conversation: {} as never, exec: vi.fn<Exec>(), appServer: { request: vi.fn() as never, close: () => {} }, codexHome: tmpdir(), env: {}, threads, stops, reads: { repeated: { warn: () => {}, recovered: () => {} } }, consoles, instructions, runners: runners({ thread }), titles: { title: () => null } });
    const app = stored({ providerRecord: threadRecord(null) });
    const old = stored({ id: 'old', providerRecord: null });

    const current = () => true;

    expect(await provider.observe([app, old], current)).toEqual({ sessions: [{ sessionId: 's1', state: 'idle', detail: null }], identities: [], lost: [], idle: [], idleSince: {}, unobserved: [] });
    expect(thread.observe).toHaveBeenCalledWith([app], current);
  });

  it('names the thread runner in the warning of a failed read, leaving its threads unobserved', async () => {
    const thread = { observe: vi.fn(async () => ({ error: 'The threads cannot be listed.' })) };
    const warnings: string[] = [];
    const provider = codexProvider({ conversation: {} as never, exec: vi.fn<Exec>(), appServer: { request: vi.fn() as never, close: () => {} }, codexHome: tmpdir(), env: {}, threads, stops, reads: { repeated: { warn: (_key, line) => warnings.push(line), recovered: () => {} } }, consoles, instructions, runners: runners({ thread }), titles: { title: () => null } });

    expect(await provider.observe([stored({ providerRecord: threadRecord(null) })])).toMatchObject({ sessions: [], unobserved: ['s1'] });
    expect(warnings).toEqual(['sessions: could not list running Codex app-server sessions: The threads cannot be listed; trying again']);
  });
});

describe('a new Codex session (PRD R107)', () => {
  it("runs as an app-server thread under a launch chosen before its start", () => {
    const provider = codexProvider({ conversation: {} as never, exec: vi.fn<Exec>(), appServer: { request: vi.fn() as never, close: () => {} }, codexHome: tmpdir(), env: {}, threads, stops, reads, consoles, instructions, runners: runners(), titles: { title: () => null } });

    expect(provider.prepare(settings(''), () => 'uuid-1')).toEqual({ launchId: 'uuid-1', providerRecord: threadRecord(null) });
    expect(codexLaunch(() => 'uuid-2')).toEqual({ launchId: 'uuid-2', providerRecord: threadRecord(null) });
  });

  it('starts, and has its turns followed from the app-server, without Switchboard hooks', () => {
    const provider = codexProvider({ conversation: {} as never, exec: vi.fn<Exec>(), appServer: { request: vi.fn() as never, close: () => {} }, codexHome: tmpdir(), env: {}, threads, stops, reads, consoles, instructions, runners: runners(), titles: { title: () => null } });

    expect(provider.interactiveRefusal()).toBeNull();
    expect(provider.followsTurns()).toBe(true);
  });
});

describe('a Codex thread record (PRD R107)', () => {
  it("reads the instructions a thread was given, and a record of another version or form, or another provider's, as no thread", () => {
    const delivered = { hash: 'hash-1', compactionId: 'compaction-1' };

    expect(threadOf({ provider: 'codex', providerRecord: threadRecord(delivered) })).toEqual({ instructions: delivered });
    expect(threadOf({ provider: 'codex', providerRecord: threadRecord(null) })).toEqual({ instructions: null });
    expect(isThread({ provider: 'acme', providerRecord: threadRecord(null) })).toBe(false);
    for (const providerRecord of [null, { version: 2, data: { instructions: null } }, { version: 1, data: {} }, { version: 1, data: { instructions: { hash: 7, compactionId: null } } }, { version: 1, data: { codeMode: true } }]) {
      expect(threadOf({ provider: 'codex', providerRecord })).toBeNull();
      expect(isThread({ provider: 'codex', providerRecord })).toBe(false);
    }
  });
});

describe("a Codex session's operations (PRD R107)", () => {
  const stored = (patch: Partial<Session>): Session => ({ id: 's1', provider: 'codex', state: 'ended', nativeSessionId: 'thread-1', ...patch }) as Session;

  it('offers an app-server thread a resume, and a codex exec run nothing', () => {
    const provider = codexProvider({ conversation: {} as never, exec: vi.fn<Exec>(), appServer: { request: vi.fn() as never, close: () => {} }, codexHome: tmpdir(), env: {}, threads, stops, reads, consoles, instructions, runners: runners(), titles: { title: () => null } });
    const ops = provider.session(stored({ providerRecord: threadRecord(null) }));

    expect(ops.resume).toBeTypeOf('function');
    expect(provider.session(stored({}))).toEqual({});
  });

  it("opens and closes an app-server session's Console terminal, a client of the thread, without the session", async () => {
    const terminals = { ensure: vi.fn(async () => {}), end: vi.fn(async () => {}), close: vi.fn(async () => {}), unended: vi.fn(() => []) };
    const provider = codexProvider({ conversation: {} as never, exec: vi.fn<Exec>(), appServer: { request: vi.fn() as never, close: () => {} }, codexHome: tmpdir(), env: {}, threads, stops, reads, consoles: terminals, instructions, runners: runners(), titles: { title: () => null } });
    const terminal = provider.session(stored({ state: 'idle', providerRecord: threadRecord(null) })).terminal?.();

    if (terminal?.kind !== 'client') throw new Error(`A thread's Console terminal is a client, not ${JSON.stringify(terminal)}.`);
    expect(terminal.id).toBe('s1/console');
    await terminal.open();
    expect(terminals.ensure.mock.calls).toEqual([['s1']]);
    expect(terminals.close).not.toHaveBeenCalled();
    await terminal.close();
    expect(terminals.close.mock.calls).toEqual([['s1']]);
    expect(provider.session(stored({ state: 'idle' })).terminal).toBeUndefined();
  });
});

describe("a Codex session's session-start hook (PRD R23)", () => {
  const stored = (patch: Partial<Session>): Session => ({ id: 's1', provider: 'codex', state: 'running', nativeSessionId: 'thread-1', ...patch }) as Session;
  const texts = { contract: (session: Session) => `contract of ${session.id}`, rules: (session: Session) => `rules of ${session.id}` };
  const provider = codexProvider({ conversation: {} as never, exec: vi.fn<Exec>(), appServer: { request: vi.fn() as never, close: () => {} }, codexHome: tmpdir(), env: {}, threads, stops, reads, consoles, instructions: texts, runners: runners(), titles: { title: () => null } });

  it('gives an app-server thread its contract and the conversation rules after a compaction or a resume', () => {
    const thread = stored({ providerRecord: threadRecord(null) });

    expect(provider.restore?.(thread, 'compact')).toEqual({ session: thread, text: 'contract of s1\n\nrules of s1' });
    expect(provider.restore?.(thread, 'resume')).toEqual({ session: thread, text: 'contract of s1\n\nrules of s1' });
  });

  it('gives a session an earlier server ran with codex exec nothing', () => {
    const run = stored({ providerRecord: null });

    expect(provider.restore?.(run, 'compact')).toBeNull();
    expect(provider.restore?.(run, 'resume')).toBeNull();
  });
});

describe('stop target (PRD R120)', () => {
  const session = (patch: Partial<Session>): Session => ({ id: 's1', provider: 'codex', state: 'running', shortId: 'thread-1', providerRecord: threadRecord(null), released: false, releasing: false, ...patch }) as Session;

  it('stops an app-server thread, one still starting before Codex gave its thread ID included, and one Switchboard is releasing', () => {
    expect(codexStopTarget(session({}))).toEqual({ sessionId: 's1', provider: 'codex', shortId: 'thread-1' });
    expect(codexStopTarget(session({ state: 'starting', shortId: null }))).toEqual({ sessionId: 's1', provider: 'codex', shortId: null });
    expect(codexStopTarget(session({ released: true, releasing: true }))).toEqual({ sessionId: 's1', provider: 'codex', shortId: 'thread-1' });
  });

  it('gives no target for an ended or released session, or a session an earlier server ran with codex exec', () => {
    expect(codexStopTarget(session({ state: 'ended' }))).toBeNull();
    expect(codexStopTarget(session({ released: true }))).toBeNull();
    expect(codexStopTarget(session({ providerRecord: null }))).toBeNull();
    expect(codexStopTarget(session({ providerRecord: null, state: 'starting', shortId: null }))).toBeNull();
  });
});
