import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FlowEvent, MarkerReading, ObservedSession, Session, SessionRunner } from '@switchboard/core';
import { MESSAGES } from '@switchboard/core';
import { ClaudeSignals, LIMIT_READ_MS } from '../signals.js';
import type { ClaudeSignalPorts } from '../signals.js';
import { projectSlug } from '../transcript.js';

const NOW = 1_800_000_000_000;
const RESET = NOW + 2 * 3_600_000;
const prompt = { type: 'user', message: { role: 'user', content: 'Go.' }, origin: { kind: 'human' } };
const usage = { type: 'assistant', message: { content: [{ type: 'text', text: "You've hit your 5-hour limit · resets 2:00pm (America/New_York)" }] }, apiError: 'usage_limit_reached', apiErrorParams: { rate_limit_info: { status: 'rejected', resetsAt: RESET / 1000, rateLimitType: 'five_hour' } }, error: 'rate_limit', isApiErrorMessage: true };

function session(patch: Partial<Session> = {}): Session {
  return {
    id: 's1', workItemId: 1, kind: 'task', provider: 'claude', nativeSessionId: 'native-1', shortId: 'native-1', cwd: 'D:/git/widgets', state: 'running', stateAt: NOW - 1_000,
    stateDetail: null, outcome: null, outcomeDetail: null, startedAt: 0, endedAt: null, released: false, releasing: false, question: null, reports: [],
    retiredIds: [], external: false, codeMode: true, launchId: 'launch-1', ...patch,
  };
}

const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/**
 * Claude's signals over the given sessions, with the held and background runners' markers by native ID and their reads, which list every session
 * asked as running unless a test gives its own, and a projects folder of its own.
 */
function signals(sessions: Session[], markers: { held?: Record<string, MarkerReading>; background?: Record<string, MarkerReading> } = {}, reads: { held?: SessionRunner['observe']; background?: SessionRunner['observe'] } = {}) {
  const projects = mkdtempSync(join(tmpdir(), 'switchboard-signals-'));
  const sent: FlowEvent[] = [];
  const logs: string[] = [];
  const gone: Array<() => void> = [];
  let now = NOW;
  let screen: () => Promise<{ keyAt?: number | null } | null> = async () => null;
  const warnings: string[] = [];
  const running: SessionRunner['observe'] = async (asked) => ({ sessions: asked.map((one): ObservedSession => ({ sessionId: one.id, state: 'running', detail: null })) });
  const ports: ClaudeSignalPorts = {
    started: () => sessions.filter((one) => one.state !== 'starting'),
    active: () => sessions.filter((one) => one.state !== 'ended'),
    session: (id) => sessions.find((one) => one.id === id) ?? null,
    held: { markers: (asked) => new Map(Object.entries(markers.held ?? {}).filter(([id]) => asked.some((one) => one.nativeSessionId === id))), observe: vi.fn(reads.held ?? running) },
    background: { markers: () => new Map(Object.entries(markers.background ?? {})), observe: vi.fn(reads.background ?? running) },
    repeated: { warn: (_key, line) => warnings.push(line), recovered: () => {} },
    projects,
    readRoster: vi.fn(async () => {}),
    onHolderGone: (listener) => gone.push(listener),
    screen: () => screen(),
    send: (event) => sent.push(event),
    now: () => now,
    log: (line) => logs.push(line),
  };

  folders.push(projects);

  return {
    signals: new ClaudeSignals(ports),
    ports,
    sent,
    logs,
    warnings,
    holderGone: () => gone.forEach((listener) => listener()),
    at: (time: number) => (now = time),
    screen: (answer: typeof screen) => (screen = answer),
    transcript: (one: Session, lines: unknown[]) => {
      const dir = join(projects, projectSlug(one.cwd));

      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${one.nativeSessionId}.jsonl`), lines.map((line) => JSON.stringify(line)).join('\n') + '\n');
    },
  };
}

const marker = (state: 'running' | 'idle' | 'failed', detail: string | null = null, patch: Partial<MarkerReading> = {}): MarkerReading => ({ at: NOW, observed: { state, detail }, recheck: false, ...patch });

describe("Claude's signals (PRD R93, R94)", () => {
  it("sends the state a held session's marker shows, with the limit its transcript shows for a failed turn, and leaves a marker the roster must decide to it", () => {
    const held = session();
    const s = signals([held, session({ id: 's2', nativeSessionId: 'native-2', shortId: 'native-2', cwd: 'D:/git/gears' })], { held: { 'native-1': marker('failed', 'rate_limit'), 'native-2': marker('idle', null, { recheck: true }) } });

    s.transcript(held, [prompt, usage]);
    s.signals.read();
    expect(s.sent).toEqual([{ type: 'state-observed', sessionId: 's1', state: 'failed', detail: 'rate_limit', limit: expect.objectContaining({ kind: 'usage', resetsAt: RESET, exact: true }) }]);
    expect(s.ports.readRoster).toHaveBeenCalledTimes(1);
  });

  it('reads the background runner\'s markers for a session not held, and none for another provider\'s session', () => {
    const background = session({ codeMode: false });
    const other = session({ id: 's2', provider: 'codex', nativeSessionId: 'thread-2', codeMode: false });
    const s = signals([background, other], { background: { 'native-1': marker('idle'), 'thread-2': marker('idle') } });

    s.signals.read();
    expect(s.sent).toEqual([{ type: 'state-observed', sessionId: 's1', state: 'idle', detail: null }]);
  });

  it("asks for one roster read per new marker of an ended session or of an unknown copy in a session's project, since only it can revive or adopt one", () => {
    const ended = session({ state: 'ended', released: true });
    const s = signals([ended, session({ id: 's2', nativeSessionId: 'native-2', cwd: 'D:/git/gears', state: 'idle' })], {
      held: { 'native-1': marker('idle') },
      background: { 'fork-1': marker('idle', null, { cwd: 'd:\\git\\gears' }), 'stranger-1': marker('idle', null, { cwd: 'D:/git/elsewhere' }) },
    });

    s.signals.read();
    s.signals.read();
    expect(s.ports.readRoster).toHaveBeenCalledTimes(1);
    expect(s.sent).toEqual([]);
  });

  it('finds a limit written after the turn end once, and stops reading it once the turn end is older than the read window', () => {
    const idle = session({ state: 'idle', stateAt: NOW - 1_000 });
    const s = signals([idle]);

    s.transcript(idle, [prompt]);
    s.signals.read();
    expect(s.sent).toEqual([]);

    s.transcript(idle, [prompt, usage]);
    s.signals.read();
    s.signals.read();
    expect(s.sent).toEqual([{ type: 'limit-found', sessionId: 's1', limit: expect.objectContaining({ resetsAt: RESET }) }]);

    s.at(NOW + LIMIT_READ_MS);
    s.transcript(idle, [prompt, usage, prompt, usage]);
    s.signals.read();
    expect(s.sent).toHaveLength(1);
  });

  it('ends the live held sessions when the holder is gone, but not a starting, ended or unheld one', () => {
    const s = signals([
      session(),
      session({ id: 's2', state: 'idle' }),
      session({ id: 's3', state: 'starting' }),
      session({ id: 's4', state: 'ended' }),
      session({ id: 's5', codeMode: false }),
    ]);

    s.holderGone();
    expect(s.sent).toEqual([
      { type: 'session-ended', sessionId: 's1', cause: MESSAGES.holderStopped },
      { type: 'session-ended', sessionId: 's2', cause: MESSAGES.holderStopped },
    ]);
    expect(s.logs).toEqual(['session s1 ended: the terminal holder stopped', 'session s2 ended: the terminal holder stopped']);
  });

  it("reads held sessions from the holder's list and the others from Claude's roster, and skips the holder read when every held session has ended", async () => {
    const held = session();
    const background = session({ id: 's2', nativeSessionId: 'native-2', codeMode: false });
    const s = signals([held, background]);

    expect(await s.signals.observe([held, background])).toEqual({
      sessions: [{ sessionId: 's2', state: 'running', detail: null }, { sessionId: 's1', state: 'running', detail: null }],
      forks: [], lost: [], idle: [], idleSince: {}, unobserved: [], typedAt: {},
    });
    expect(s.ports.held.observe).toHaveBeenCalledWith([held]);
    expect(s.ports.background.observe).toHaveBeenCalledWith([background]);

    const ended = session({ state: 'ended', released: true });

    expect(await s.signals.observe([ended])).toMatchObject({ sessions: [], unobserved: ['s1'] });
    expect(s.ports.held.observe).toHaveBeenCalledTimes(1);
  });

  it("gives a turn end the read finds first the limit its transcript shows, and none to a turn end the store already has, as a marker's would be", async () => {
    const running = session();
    const s = signals([running], {}, { held: async (asked) => ({ sessions: asked.map((one): ObservedSession => ({ sessionId: one.id, state: 'failed', detail: 'rate_limit' })) }) });

    s.transcript(running, [prompt, usage]);
    expect((await s.signals.observe([running])).sessions).toEqual([{ sessionId: 's1', state: 'failed', detail: 'rate_limit', limit: expect.objectContaining({ kind: 'usage', resetsAt: RESET, exact: true }) }]);

    const settled = signals([session({ state: 'failed', stateDetail: 'rate_limit' })], {}, { held: async (asked) => ({ sessions: asked.map((one): ObservedSession => ({ sessionId: one.id, state: 'failed', detail: 'rate_limit' })) }) });

    settled.transcript(running, [prompt, usage]);
    expect((await settled.signals.observe([session()])).sessions).toEqual([{ sessionId: 's1', state: 'failed', detail: 'rate_limit' }]);
  });

  it("gives when the operator last typed in the terminal of a held session that waits on its usage limit, and leaves it out when the holder cannot tell", async () => {
    const limit = { kind: 'usage' as const, window: 'five_hour', resetsAt: RESET, exact: true, cli: false, message: null, since: NOW - 60_000, at: NOW - 60_000, launchId: 'launch-1', attempts: 0, nextAt: RESET };
    const limited = session({ state: 'failed', stateDetail: 'rate_limit', rateLimit: limit });
    const s = signals([limited, session({ id: 's2', state: 'idle' })]);
    const typed = async () => (await s.signals.observe([limited, session({ id: 's2', state: 'idle' })])).typedAt;

    s.screen(async () => ({ keyAt: NOW - 5 }));
    expect(await typed()).toEqual({ s1: NOW - 5 });
    s.screen(async () => ({ keyAt: null }));
    expect(await typed()).toEqual({ s1: null });
    s.screen(async () => null);
    expect(await typed()).toEqual({});
    s.screen(async () => ({}));
    expect(await typed()).toEqual({});
    s.screen(async () => Promise.reject(new Error('The holder did not answer.')));
    expect(await typed()).toEqual({});
  });
});
