import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '@switchboard/core';
import type { AttachResult, ClassifyInput, Exec, Playbook, Session, Settings } from '@switchboard/core';
import { CLAUDE_ALIASES, claudeLaunch, claudeModelChoices, claudeProvider } from '../provider.js';

const settings = (model: string, triage: string, claudePath = 'claude'): Settings => ({ ...DEFAULT_SETTINGS, sessions: { ...DEFAULT_SETTINGS.sessions, model, claudePath }, triage: { ...DEFAULT_SETTINGS.triage, model: triage } });
const playbook = (model: string | null, provider: 'claude' | 'codex' | null): Playbook => ({ model, provider }) as Playbook;
/** Another provider's models, as the server's registry tells Claude which they are. */
const foreign = (model: string): boolean => model.startsWith('gpt-');
const held = { attach: vi.fn() };
const OUTPUT = readFileSync(join(import.meta.dirname, 'fixtures', 'classifier-output.json'), 'utf8');
const INPUT: ClassifyInput = { systemPrompt: 'Classify the issue.', choices: [{ name: 'dev:develop', description: 'Build a change', focus: null }], rates: false, focusIds: [], context: 'Issue #1 text', model: null, timeoutSeconds: 180, cwd: 'C:/home/.switchboard' };

describe('model choices (PRD R122)', () => {
  it("offers Claude's aliases, then each other Claude model settings.json names, once, and no Codex model", () => {
    const choices = claudeModelChoices(settings('claude-opus-4-1', 'sonnet'), [playbook('claude-haiku-4-5', null), playbook('gpt-6.2-sol', 'codex'), playbook('gpt-5', null), playbook(null, 'claude'), playbook('claude-opus-4-1', 'claude')], foreign);

    expect(choices.map((one) => one.id)).toEqual([...CLAUDE_ALIASES, 'claude-opus-4-1', 'claude-haiku-4-5']);
    expect(choices[0]).toEqual({ id: 'opus', label: 'opus' });
  });
});

describe('claudeProvider', () => {
  it("names Claude, offers its configured model with the choices, and runs triage with the configured CLI and Claude's settings", async () => {
    const exec = vi.fn<Exec>(async () => ({ code: 0, stdout: OUTPUT, stderr: '', missing: false, timedOut: false }));
    const provider = claudeProvider({ exec, settingsPath: join(tmpdir(), 'switchboard-no-such-dir', 'settings.json'), foreign, held });

    expect(provider.label).toBe('Claude');
    expect(provider.icon).toMatch(/^M[0-9.]/);
    expect(await provider.models(settings('claude-opus-4-1', ''), [])).toEqual({ configured: 'claude-opus-4-1', choices: claudeModelChoices(settings('claude-opus-4-1', ''), [], foreign) });
    expect(await provider.classify(INPUT, settings('', '', 'custom-claude'))).toMatchObject({ playbook: 'dev:develop' });
    expect(exec.mock.calls[0]![0]).toBe('custom-claude');
  });

  it('is available when the configured CLI is found, and not when it is missing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'switchboard-claude-'));
    const cli = join(dir, 'claude.exe');
    const provider = claudeProvider({ exec: vi.fn<Exec>(), settingsPath: join(dir, 'settings.json'), foreign, held });

    try {
      writeFileSync(cli, '');
      chmodSync(cli, 0o755);

      expect(await provider.available(settings('', '', cli))).toBe(true);
      expect(await provider.available(settings('', '', join(dir, 'missing.exe')))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('a new Claude session (PRD R93)', () => {
  it('is held in Code Mode with its Claude session ID and launch chosen first, and held without Code Mode when sessions.codeMode is off', () => {
    const ids = (() => { let next = 0; return () => `uuid-${++next}`; })();
    const provider = claudeProvider({ exec: vi.fn<Exec>(), settingsPath: join(tmpdir(), 'switchboard-no-such-dir', 'settings.json'), foreign, held });
    const codeMode = (on: boolean): Settings => ({ ...DEFAULT_SETTINGS, sessions: { ...DEFAULT_SETTINGS.sessions, codeMode: on } });

    expect(provider.prepare(codeMode(true), ids)).toEqual({ codeMode: true, nativeSessionId: 'uuid-1', launchId: 'uuid-2' });
    expect(claudeLaunch(codeMode(false), ids)).toEqual({ codeMode: true, nativeSessionId: 'uuid-3', launchId: 'uuid-4', withoutCodeMode: true });
  });
});

describe("a Claude session's operations (PRD R81, R95)", () => {
  const stored = (patch: Partial<Session>): Session => ({ id: 's1', provider: 'claude', state: 'ended', nativeSessionId: 'native-1', codeMode: true, ...patch }) as Session;

  it('attaches to and resumes a held session or an ended one never held, and offers one in your own window nothing', async () => {
    const attach = vi.fn(async (id: string): Promise<AttachResult> => (id === 's1' ? { port: 4100, token: 't', session: id } : { refused: 'no', status: 409 }));
    const provider = claudeProvider({ exec: vi.fn<Exec>(), settingsPath: '', foreign, held: { attach } });
    const ops = provider.session(stored({ state: 'idle' }));

    expect(await ops.attach?.()).toEqual({ port: 4100, token: 't', session: 's1' });
    expect(await ops.resume?.()).toBeNull();
    expect(await provider.session(stored({ id: 's2', codeMode: false })).resume?.()).toBe('no');
    expect(provider.session(stored({ codeMode: false, state: 'running' }))).toEqual({});
    expect(provider.session(stored({ codeMode: false, nativeSessionId: null }))).toEqual({});
  });
});
