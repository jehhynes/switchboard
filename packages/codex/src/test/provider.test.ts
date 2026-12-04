import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '@switchboard/core';
import type { ClassifyInput, Exec, Session, Settings } from '@switchboard/core';
import { CODEX_MODELS_MS, codexLaunch, codexLegacy, codexModelChoices, codexProvider, codexReconcile, codexStopTarget, LEGACY_CODEX_ENDED, withConfigured } from '../provider.js';
import type { CodexInstructionPorts, CodexReadPorts, CodexRunnerPorts } from '../provider.js';
import type { ThreadResumePorts } from '../app-server/threadResume.js';
import { THREAD } from '../app-server/threadStop.js';
import type { CodexStopPorts } from '../app-server/threadStop.js';

const settings = (model: string, codexPath = 'codex'): Settings => ({ ...DEFAULT_SETTINGS, sessions: { ...DEFAULT_SETTINGS.sessions, codexPath, codex: { ...DEFAULT_SETTINGS.sessions.codex, model } } });
/** Unused: these tests run no session operation. */
const threads = {} as ThreadResumePorts;
const stops = {} as Omit<CodexStopPorts, 'consoles'>;
const consoles = { ensure: vi.fn(), end: vi.fn(), unended: vi.fn(() => []) };
const reads = {} as CodexReadPorts;
const instructions = {} as CodexInstructionPorts;
/** Codex's runners, given so the provider builds none; unused unless a test passes its own. */
const runners = (given: object = {}) => ({ thread: {}, exec: {}, codexPath: () => 'codex', nodePath: () => 'node', switchboardFolder: tmpdir(), ...given }) as unknown as CodexRunnerPorts;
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
    const provider = codexProvider({ exec: vi.fn<Exec>(), appServer: { request: request as never }, codexHome: tmpdir(), env: {}, threads, stops, reads, consoles, instructions, runners: runners() });

    expect(provider.label).toBe('Codex');
    expect(provider.icon).toMatch(/^M[0-9.]/);
    expect(await provider.models(settings('gpt-custom'), [])).toEqual({ configured: 'gpt-custom', choices: [{ id: 'gpt-custom', label: 'gpt-custom' }] });
    expect(await provider.models(settings(''), [])).toEqual({ configured: '', choices: [{ id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' }] });
    expect(await provider.models(settings(''), [])).toEqual({ configured: '', choices: [{ id: 'gpt-6.2-sol', label: 'GPT-6.2 Sol' }] });
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('offers the configured model alone when the list is slow, and the list once it arrives', async () => {
    vi.useFakeTimers();
    let answer: (value: unknown) => void = () => {};
    const request = vi.fn(() => new Promise((done) => (answer = done)));
    const provider = codexProvider({ exec: vi.fn<Exec>(), appServer: { request: request as never }, codexHome: tmpdir(), env: {}, threads, stops, reads, consoles, instructions, runners: runners() });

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
      const provider = codexProvider({ exec, appServer: { request: vi.fn() as never }, codexHome, env: { CODEX_HOME: codexHome }, threads, stops, reads, consoles, instructions, runners: runners() });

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
  const stored = (id: string, patch: Partial<Session>): Session => ({ id, provider: 'codex', state: 'starting', shortId: null, external: false, ...patch }) as Session;

  it('settles each start a stopped server left through the runner that started it, an app-server thread or codex exec', async () => {
    const thread = { reconcile: vi.fn(async (asked: Session[]) => asked.map((one) => ({ sessionId: one.id, failed: 'thread' }))) };
    const exec = { reconcile: vi.fn(async (asked: Session[]) => asked.map((one) => ({ sessionId: one.id, failed: 'exec' }))) };
    const app = stored('s1', { execution: 'app-server' });
    const old = stored('s2', { execution: null });

    expect(await codexReconcile([app, old, stored('s3', { state: 'ended', execution: 'app-server' })], { thread, exec })).toEqual([
      { sessionId: 's2', failed: 'exec' },
      { sessionId: 's1', failed: 'thread' },
    ]);
    expect(thread.reconcile).toHaveBeenCalledWith([app]);
    expect(exec.reconcile).toHaveBeenCalledWith([old]);
  });

  it('ends a session an earlier server ran with codex exec, which ends with its turn, and leaves threads, registered and external ones', () => {
    expect(codexLegacy(stored('s1', { state: 'running', execution: null }))).toEqual({ cause: LEGACY_CODEX_ENDED, stop: false });
    expect(codexLegacy(stored('s1', { state: 'running', execution: 'app-server' }))).toBeNull();
    expect(codexLegacy(stored('s1', { state: 'running', execution: null, registered: true }))).toBeNull();
    expect(codexLegacy(stored('s1', { state: 'running', execution: null, external: true }))).toBeNull();
  });
});

describe("reading Codex sessions (PRD R93)", () => {
  const stored = (patch: Partial<Session>): Session => ({ id: 's1', provider: 'codex', state: 'running', nativeSessionId: 'thread-1', ...patch }) as Session;

  it("reads app-server threads through the thread runner and runs an earlier server started through the exec runner, naming each in the warning of a failed read", async () => {
    const thread = { observe: vi.fn(async (asked: Session[]) => ({ sessions: asked.map((one) => ({ sessionId: one.id, state: 'idle' as const, detail: null })) })) };
    const exec = { observe: vi.fn(async () => ({ error: 'The runs cannot be listed.' })) };
    const warnings: string[] = [];
    const provider = codexProvider({ exec: vi.fn<Exec>(), appServer: { request: vi.fn() as never }, codexHome: tmpdir(), env: {}, threads, stops, reads: { repeated: { warn: (_key, line) => warnings.push(line), recovered: () => {} } }, consoles, instructions, runners: runners({ thread, exec }) });
    const app = stored({ execution: 'app-server' });
    const old = stored({ id: 'old', execution: null });

    expect(await provider.observe([app, old])).toEqual({ sessions: [{ sessionId: 's1', state: 'idle', detail: null }], forks: [], lost: [], idle: [], idleSince: {}, unobserved: ['old'] });
    expect(thread.observe).toHaveBeenCalledWith([app]);
    expect(exec.observe).toHaveBeenCalledWith([old]);
    expect(warnings).toEqual(['sessions: could not list running Codex sessions: The runs cannot be listed; trying again']);
  });
});

describe('a new Codex session (PRD R107)', () => {
  it("runs as an app-server thread under a launch chosen before its start", () => {
    const provider = codexProvider({ exec: vi.fn<Exec>(), appServer: { request: vi.fn() as never }, codexHome: tmpdir(), env: {}, threads, stops, reads, consoles, instructions, runners: runners() });

    expect(provider.prepare(DEFAULT_SETTINGS, () => 'uuid-1')).toEqual({ launchId: 'uuid-1', fields: { execution: 'app-server' } });
    expect(codexLaunch(() => 'uuid-2')).toEqual({ launchId: 'uuid-2', fields: { execution: 'app-server' } });
  });
});

describe("a Codex session's operations (PRD R107)", () => {
  const stored = (patch: Partial<Session>): Session => ({ id: 's1', provider: 'codex', state: 'ended', nativeSessionId: 'thread-1', ...patch }) as Session;

  it('offers an app-server thread a resume but no attach, and a codex exec run nothing', () => {
    const provider = codexProvider({ exec: vi.fn<Exec>(), appServer: { request: vi.fn() as never }, codexHome: tmpdir(), env: {}, threads, stops, reads, consoles, instructions, runners: runners() });
    const ops = provider.session(stored({ execution: 'app-server' }));

    expect(ops.attach).toBeUndefined();
    expect(ops.resume).toBeTypeOf('function');
    expect(provider.session(stored({}))).toEqual({});
  });

  it("opens and closes an app-server session's Console terminal without the session", async () => {
    const terminals = { ensure: vi.fn(async () => {}), end: vi.fn(async () => {}), unended: vi.fn(() => []) };
    const provider = codexProvider({ exec: vi.fn<Exec>(), appServer: { request: vi.fn() as never }, codexHome: tmpdir(), env: {}, threads, stops, reads, consoles: terminals, instructions, runners: runners() });
    const ops = provider.session(stored({ state: 'idle', execution: 'app-server' }));

    await ops.openConsole?.();
    await ops.closeConsole?.();
    expect(terminals.ensure).toHaveBeenCalledWith('s1');
    expect(terminals.end).toHaveBeenCalledWith('s1');
    expect(provider.session(stored({ state: 'idle' })).openConsole).toBeUndefined();
  });
});

describe("a Codex session's session-start hook (PRD R23)", () => {
  const stored = (patch: Partial<Session>): Session => ({ id: 's1', provider: 'codex', state: 'running', nativeSessionId: 'thread-1', ...patch }) as Session;
  const texts = { contract: (session: Session) => `contract of ${session.id}`, rules: (session: Session) => `rules of ${session.id}` };
  const provider = codexProvider({ exec: vi.fn<Exec>(), appServer: { request: vi.fn() as never }, codexHome: tmpdir(), env: {}, threads, stops, reads, consoles, instructions: texts, runners: runners() });

  it('gives an app-server thread its contract and the conversation rules after a compaction or a resume', () => {
    const thread = stored({ execution: 'app-server' });

    expect(provider.restore?.(thread, 'thread-1', 'compact')).toEqual({ session: thread, text: 'contract of s1\n\nrules of s1' });
    expect(provider.restore?.(thread, 'thread-1', 'resume')).toEqual({ session: thread, text: 'contract of s1\n\nrules of s1' });
  });

  it('gives a codex exec run its contract after a compaction only, and an ID no session has nothing', () => {
    const run = stored({ execution: null });

    expect(provider.restore?.(run, 'thread-1', 'compact')).toEqual({ session: run, text: 'contract of s1' });
    expect(provider.restore?.(run, 'thread-1', 'resume')).toBeNull();
    expect(provider.restore?.(null, 'thread-1', 'compact')).toBeNull();
  });
});

describe('stop target (PRD R120)', () => {
  const session = (patch: Partial<Session>): Session => ({ id: 's1', provider: 'codex', state: 'running', shortId: 'thread-1', execution: 'app-server', released: false, releasing: false, ...patch }) as Session;

  it('stops an app-server thread, one still starting before Codex gave its thread ID included, and one Switchboard is releasing', () => {
    expect(codexStopTarget(session({}))).toEqual({ sessionId: 's1', provider: 'codex', shortId: 'thread-1', data: THREAD });
    expect(codexStopTarget(session({ state: 'starting', shortId: null }))).toEqual({ sessionId: 's1', provider: 'codex', shortId: null, data: THREAD });
    expect(codexStopTarget(session({ released: true, releasing: true }))).toEqual({ sessionId: 's1', provider: 'codex', shortId: 'thread-1', data: THREAD });
  });

  it('stops a session from before app-server threads by its short ID once it has started', () => {
    expect(codexStopTarget(session({ execution: null }))).toEqual({ sessionId: 's1', provider: 'codex', shortId: 'thread-1' });
    expect(codexStopTarget(session({ execution: null, state: 'starting', shortId: null }))).toBeNull();
  });

  it('gives no target for an ended or released session', () => {
    expect(codexStopTarget(session({ state: 'ended' }))).toBeNull();
    expect(codexStopTarget(session({ released: true }))).toBeNull();
  });
});
