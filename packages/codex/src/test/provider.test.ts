import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '@switchboard/core';
import type { ClassifyInput, Exec, Session, Settings } from '@switchboard/core';
import { CODEX_MODELS_MS, codexLaunch, codexModelChoices, codexProvider, withConfigured } from '../provider.js';

const settings = (model: string, codexPath = 'codex'): Settings => ({ ...DEFAULT_SETTINGS, sessions: { ...DEFAULT_SETTINGS.sessions, codexPath, codex: { ...DEFAULT_SETTINGS.sessions.codex, model } } });
const threads = { resume: vi.fn(), resumedElsewhere: vi.fn() };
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
    const provider = codexProvider({ exec: vi.fn<Exec>(), appServer: { request: request as never }, codexHome: tmpdir(), env: {}, threads });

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
    const provider = codexProvider({ exec: vi.fn<Exec>(), appServer: { request: request as never }, codexHome: tmpdir(), env: {}, threads });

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
      const provider = codexProvider({ exec, appServer: { request: vi.fn() as never }, codexHome, env: { CODEX_HOME: codexHome }, threads });

      expect(await provider.classify(INPUT, settings('', 'custom-codex'))).toMatchObject({ playbook: 'dev:build' });
      expect(exec.mock.calls[0]![0]).toBe('custom-codex');
      expect(exec.mock.calls[0]![2].env).toEqual({ CODEX_HOME: codexHome });
      expect(await provider.available(settings('', join(codexHome, 'missing.exe')))).toBe(false);
    } finally {
      rmSync(codexHome, { recursive: true, force: true });
    }
  });
});

describe('a new Codex session (PRD R107)', () => {
  it("runs as an app-server thread under a launch chosen before its start", () => {
    const provider = codexProvider({ exec: vi.fn<Exec>(), appServer: { request: vi.fn() as never }, codexHome: tmpdir(), env: {}, threads });

    expect(provider.prepare(DEFAULT_SETTINGS, () => 'uuid-1')).toEqual({ execution: 'app-server', launchId: 'uuid-1' });
    expect(codexLaunch(() => 'uuid-2')).toEqual({ execution: 'app-server', launchId: 'uuid-2' });
  });
});

describe("a Codex session's operations (PRD R107)", () => {
  const stored = (patch: Partial<Session>): Session => ({ id: 's1', provider: 'codex', state: 'ended', nativeSessionId: 'thread-1', ...patch }) as Session;

  it('resumes an app-server thread through its thread resume, and offers a codex exec run nothing', async () => {
    const resumes = { resume: vi.fn(async (id: string) => `refused ${id}`), resumedElsewhere: vi.fn() };
    const provider = codexProvider({ exec: vi.fn<Exec>(), appServer: { request: vi.fn() as never }, codexHome: tmpdir(), env: {}, threads: resumes });
    const ops = provider.session(stored({ execution: 'app-server' }));

    expect(ops.attach).toBeUndefined();
    expect(await ops.resume?.()).toBe('refused s1');
    ops.resumedElsewhere?.();
    expect(resumes.resumedElsewhere).toHaveBeenCalledWith('s1');
    expect(provider.session(stored({}))).toEqual({});
  });
});
