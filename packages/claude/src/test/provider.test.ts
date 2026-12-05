import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { fieldDefaults } from '@switchboard/core';
import type { ClassifyInput, Exec, ProviderValues, Session } from '@switchboard/core';
import { CLAUDE, claudeLaunch, claudeModelChoices, claudeProvider, claudeReconcile, claudeStopTarget } from '../provider.js';
import { CLAUDE_SETTINGS } from '../settings.js';
import type { ClaudeRunnerPorts } from '../provider.js';
import type { HeldResumePorts } from '../sessions/heldResume.js';
import type { ClaudeStopPorts } from '../sessions/heldStop.js';
import type { ClaudeSignalPorts } from '../sessions/signals.js';
import type { MarkerWatchPorts } from '../hooks/markerWatch.js';
import type { ClaudeReportPorts } from '../sessions/reports.js';
import { heldRecord } from '../sessions/record.js';

/** Claude's own settings, read from a `sessions` object as the server reads them. */
const settings = (sessions: ProviderValues): ProviderValues => ({ ...fieldDefaults(CLAUDE_SETTINGS.fields), ...sessions });
/** Another provider's models, as the server's registry tells Claude which they are. */
const foreign = (model: string): boolean => model.startsWith('gpt-');
/** Unused: these tests run no session operation. */
const held = {} as HeldResumePorts;
const stops = {} as ClaudeStopPorts;
const signals = { onHolderGone: () => {} } as unknown as ClaudeSignalPorts;
const markers = {} as Omit<MarkerWatchPorts, 'read'>;
const reports = {} as ClaudeReportPorts;
/** Claude's runners, given so the provider builds none: `held` the holder's. */
const runners = (held: object = {}) => ({ held, nodePath: () => 'node' }) as unknown as ClaudeRunnerPorts;
const OUTPUT = readFileSync(join(import.meta.dirname, 'fixtures', 'classifier-output.json'), 'utf8');
const INPUT: ClassifyInput = { systemPrompt: 'Classify the issue.', choices: [{ name: 'dev:develop', description: 'Build a change', focus: null }], rates: false, focusIds: [], context: 'Issue #1 text', model: null, timeoutSeconds: 180, cwd: 'C:/home/.switchboard' };

describe('model choices (PRD R122)', () => {
  it("offers Claude's aliases, then its configured model and each other Claude model settings.json names, once, and no Codex model", () => {
    const choices = claudeModelChoices(settings({ model: 'claude-opus-4-1' }), ['sonnet', 'claude-haiku-4-5', 'gpt-5', '', ' claude-opus-4-1 '], foreign);

    // Claude Code's aliases and their 1M-context variants, as PRD R122 names them.
    expect(choices.map((one) => one.id)).toEqual(['opus', 'sonnet', 'haiku', 'opus[1m]', 'sonnet[1m]', 'claude-opus-4-1', 'claude-haiku-4-5']);
    expect(choices[0]).toEqual({ id: 'opus', label: 'opus' });
  });
});

describe('claudeProvider', () => {
  it("names Claude, offers its configured model with the choices, and runs triage with the configured CLI and Claude's settings", async () => {
    const exec = vi.fn<Exec>(async () => ({ code: 0, stdout: OUTPUT, stderr: '', missing: false, timedOut: false }));
    const provider = claudeProvider({ conversation: { projectsDir: '', claudeConfig: '' }, exec, settingsPath: join(tmpdir(), 'switchboard-no-such-dir', 'settings.json'), foreign, held, stops, signals, markers, reports, runners: runners() });

    expect(CLAUDE.label).toBe('Claude');
    expect(CLAUDE.icon).toMatch(/^M[0-9.]/);
    expect(await provider.models(settings({ model: 'claude-opus-4-1' }), ['claude-haiku-4-5'])).toEqual({ configured: 'claude-opus-4-1', choices: claudeModelChoices(settings({ model: 'claude-opus-4-1' }), ['claude-haiku-4-5'], foreign) });
    expect(await provider.classify(INPUT, settings({ claudePath: 'custom-claude' }))).toMatchObject({ playbook: 'dev:develop' });
    expect(exec.mock.calls[0]![0]).toBe('custom-claude');
  });

  it("installs the hooks into Claude's settings file, and reports a settings file it must not change", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'switchboard-claude-'));
    const settingsPath = join(dir, '.claude', 'settings.json');
    const provider = claudeProvider({ conversation: { projectsDir: '', claudeConfig: '' }, exec: vi.fn<Exec>(), settingsPath, foreign, held, stops, signals, markers, reports, runners: { ...runners(), switchboardFolder: join(dir, '.switchboard') } as ClaudeRunnerPorts });

    try {
      expect(await provider.installHooks()).toBeNull();
      expect(readFileSync(settingsPath, 'utf8')).toContain(`${join(dir, '.switchboard', 'hook.mjs').replaceAll('\\', '/')}`);

      writeFileSync(settingsPath, '{ not json');
      expect(await provider.installHooks()).toMatch(/settings/i);
      expect(readFileSync(settingsPath, 'utf8')).toBe('{ not json');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('is available when the configured CLI is found, and not when it is missing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'switchboard-claude-'));
    const cli = join(dir, 'claude.exe');
    const provider = claudeProvider({ conversation: { projectsDir: '', claudeConfig: '' }, exec: vi.fn<Exec>(), settingsPath: join(dir, 'settings.json'), foreign, held, stops, signals, markers, reports, runners: runners() });

    try {
      writeFileSync(cli, '');
      chmodSync(cli, 0o755);

      expect(await provider.available(settings({ claudePath: cli }))).toBe(true);
      expect(await provider.available(settings({ claudePath: join(dir, 'missing.exe') }))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('a new interactive Claude session (PRD R93)', () => {
  it('is refused while Install hooks is off, as the provider reads it at each check', () => {
    let hooks = false;
    const provider = claudeProvider({ conversation: { projectsDir: '', claudeConfig: '' }, exec: vi.fn<Exec>(), settingsPath: join(tmpdir(), 'switchboard-no-such-dir', 'settings.json'), foreign, held, stops, signals, markers, reports, runners: { ...runners(), hooks: () => hooks } as ClaudeRunnerPorts });

    expect(provider.interactiveRefusal()).toContain('Install hooks turned on in Settings › Advanced');
    hooks = true;
    expect(provider.interactiveRefusal()).toBeNull();
  });

  it("has its turns followed by the server only while Install hooks is on, as the provider reads it at each check (PRD R95)", () => {
    let hooks = false;
    const provider = claudeProvider({ conversation: { projectsDir: '', claudeConfig: '' }, exec: vi.fn<Exec>(), settingsPath: join(tmpdir(), 'switchboard-no-such-dir', 'settings.json'), foreign, held, stops, signals, markers, reports, runners: { ...runners(), hooks: () => hooks } as ClaudeRunnerPorts });

    expect(provider.followsTurns()).toBe(false);
    hooks = true;
    expect(provider.followsTurns()).toBe(true);
  });
});

describe('a new Claude session (PRD R93)', () => {
  it('is held in Code Mode with its Claude session ID and launch chosen first, and held without Code Mode when sessions.codeMode is off', () => {
    const ids = (() => { let next = 0; return () => `uuid-${++next}`; })();
    const provider = claudeProvider({ conversation: { projectsDir: '', claudeConfig: '' }, exec: vi.fn<Exec>(), settingsPath: join(tmpdir(), 'switchboard-no-such-dir', 'settings.json'), foreign, held, stops, signals, markers, reports, runners: runners() });
    const codeMode = (on: boolean) => settings({ codeMode: on });

    expect(provider.prepare(codeMode(true), ids)).toEqual({ nativeSessionId: 'uuid-1', launchId: 'uuid-2', providerRecord: heldRecord(true) });
    expect(claudeLaunch(codeMode(false), ids)).toEqual({ nativeSessionId: 'uuid-3', launchId: 'uuid-4', providerRecord: heldRecord(false) });
  });
});

describe("a Claude session's operations (PRD R95)", () => {
  const stored = (patch: Partial<Session>): Session => ({ id: 's1', provider: 'claude', state: 'ended', nativeSessionId: 'native-1', providerRecord: heldRecord(true), ...patch }) as Session;

  /** Ports of a holder that holds `s1` live, with the sessions this test stores; what the operations here do not use throws. */
  const ports = (sessions: Session[]): HeldResumePorts & { sent: unknown[]; reserved: string[] } => {
    const sent: unknown[] = [];
    const reserved: string[] = [];
    const unused = () => {
      throw new Error('not used here');
    };

    return {
      sent,
      reserved,
      holder: async () => ({ holder: { list: async () => [{ session: 's1', exitedAt: null }] } }) as never,
      holderRecord: () => ({ port: 4100, token: 't' }),
      session: (id) => sessions.find((one) => one.id === id) ?? null,
      launch: unused,
      lanes: { ending: () => false, afterEnd: async () => {}, resumeInFlight: () => false, resume: unused, reserve: (id) => void reserved.push(id), unreserve: () => {} },
      runner: { leftovers: unused, resumeHeld: unused, newLaunchId: unused, stop: unused },
      hooks: () => true,
      readRoster: unused,
      guard: () => {},
      send: (event) => void sent.push(event),
      run: (work) => work(),
      log: () => {},
    };
  };
  const provider = (held: HeldResumePorts) => claudeProvider({ conversation: { projectsDir: '', claudeConfig: '' }, exec: vi.fn<Exec>(), settingsPath: '', foreign, held, stops, signals, markers, reports, runners: runners(held.runner) });

  it("attaches to and resumes a held session, whose Console shows its own process, checks its reports, and only checks the reports of a session Switchboard did not hold", async () => {
    const held = ports([stored({ state: 'idle' })]);
    const claude = provider(held);
    const ops = claude.session(stored({ state: 'idle' }));

    expect(Object.keys(ops).sort()).toEqual(['attach', 'authorizeReport', 'resume', 'terminal']);
    expect(ops.terminal?.()).toEqual({ kind: 'session', id: 's1' });
    expect(await ops.attach?.()).toEqual({ port: 4100, token: 't', session: 's1' });
    expect(held.reserved).toEqual(['s1']);
    expect(await ops.resume?.()).toBeNull();
    for (const unheld of [stored({ id: 's2', providerRecord: null }), stored({ providerRecord: null, state: 'running' })]) {
      expect(Object.keys(claude.session(unheld))).toEqual(['authorizeReport']);
    }

    // A copy that is not the session's own is refused, held or not.
    const readRoster = vi.fn(async () => {});
    const checking = claudeProvider({ conversation: { projectsDir: '', claudeConfig: '' }, exec: vi.fn<Exec>(), settingsPath: '', foreign, held, stops, signals, markers, reports: { ...reports, readRoster }, runners: runners(held.runner) });
    const unheld = checking.session(stored({ providerRecord: null, nativeSessionId: 'native-1' }));

    expect(unheld.authorizeReport?.({ CLAUDE_CODE_SESSION_ID: 'native-1' })).toBeNull();
    expect(unheld.authorizeReport?.({ CLAUDE_CODE_SESSION_ID: 'old-copy-1' })).toBe('Session old-copy is not the session Switchboard started, so the report was not recorded.');
  });

  it('holds a held session again when a roster read finds it running, and never one that was not held', async () => {
    const ended = stored({ launchId: 'launch-1' });
    const unheld = stored({ id: 's2', providerRecord: null, launchId: 'launch-2' });
    const held = ports([ended, unheld]);

    expect(await provider(held).reconcile([ended, unheld])).toEqual([]);
    expect(held.sent).toEqual([{ type: 'resumed', sessionId: 's1', launchId: 'launch-1' }]);
  });
});

describe('a restart (PRD R43, R93)', () => {
  const stored = (id: string, patch: Partial<Session>): Session => ({ id, provider: 'claude', state: 'starting', shortId: null, released: false, releasing: false, ...patch }) as Session;

  it('settles each start a stopped server left through the Code Mode runner, and holds again an ended one a read found running', async () => {
    const held = { reconcile: vi.fn(async (asked: Session[]) => asked.map((one) => ({ sessionId: one.id, failed: 'held' }))) };
    const revived: string[] = [];
    const starting = stored('s1', { providerRecord: heldRecord(true) });

    expect(await claudeReconcile([starting, stored('s3', { state: 'ended', providerRecord: heldRecord(true) })], held, { revive: (id) => void revived.push(id) })).toEqual([{ sessionId: 's1', failed: 'held' }]);
    expect(held.reconcile).toHaveBeenCalledWith([starting]);
    expect(revived).toEqual(['s3']);
  });

  it('asks the runner nothing when no session is starting', async () => {
    const held = { reconcile: vi.fn(async () => []) };

    expect(await claudeReconcile([stored('s1', { state: 'idle', providerRecord: heldRecord(true) })], held, { revive: () => {} })).toEqual([]);
    expect(held.reconcile).not.toHaveBeenCalled();
  });
});

describe('stop target (PRD R120)', () => {
  const session = (patch: Partial<Session>): Session => ({ id: 's1', provider: 'claude', state: 'running', shortId: 'abc12345', released: false, releasing: false, ...patch }) as Session;

  it('stops a held session by its short ID, a starting one included, since the holder ends it once its start returns', () => {
    expect(claudeStopTarget(session({ providerRecord: heldRecord(true) }))).toEqual({ sessionId: 's1', provider: 'claude', shortId: 'abc12345' });
    expect(claudeStopTarget(session({ providerRecord: heldRecord(true), state: 'starting', shortId: null }))).toEqual({ sessionId: 's1', provider: 'claude', shortId: null });
  });

  it('gives no target for an ended session, or for any session Switchboard did not hold', () => {
    expect(claudeStopTarget(session({ state: 'ended', providerRecord: heldRecord(true) }))).toBeNull();
    expect(claudeStopTarget(session({}))).toBeNull();
    expect(claudeStopTarget(session({ released: true, releasing: true }))).toBeNull();
    expect(claudeStopTarget(session({ state: 'starting', shortId: null }))).toBeNull();
  });
});
