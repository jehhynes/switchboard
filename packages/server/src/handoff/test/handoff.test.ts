import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { CarriedEntry } from '@volant/domain/conversation/handoff';
import type { ProviderKind } from '@volant/domain/contract/provider';
import type { Session } from '@volant/domain/model';
import { Handoffs } from '../handoff.js';

const T0 = Date.UTC(2026, 11, 11, 10, 0);
const cleanup: string[] = [];

afterEach(() => {
  for (const dir of cleanup.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

const session = (id: string, provider: string, nativeSessionId: string | null, startedAt = T0): Session =>
  ({ id, workItemId: 4, kind: 'task', provider, nativeSessionId, shortId: null, cwd: 'D:/git/widgets', state: 'idle', stateAt: T0, stateDetail: null, outcome: null, outcomeDetail: null, startedAt, endedAt: null, released: false, releasing: false, question: null, reports: [], retiredIds: [] }) as Session;

/** A provider whose exporter reads `read` by native ID and whose every model takes `window`. */
const provider = (label: string, read: Record<string, CarriedEntry[] | { error: string }>, window: number | null): ProviderKind =>
  ({ label, exportConversation: async (one: Session) => read[one.nativeSessionId ?? ''] ?? [], contextWindow: async () => window }) as unknown as ProviderKind;

/** Handoffs over `sessions` of Acme and Beta, Beta's one model taking `window`; `extra` replaces deps. */
function handoffs(sessions: Session[], read: Record<string, CarriedEntry[] | { error: string }>, window: number | null = 1_000, extra: Partial<ConstructorParameters<typeof Handoffs>[0]> = {}) {
  const kinds = new Map([
    ['acme', provider('Acme', read, 1_000)],
    ['beta', provider('Beta', read, window)],
  ]);

  return new Handoffs({
    sessionsFor: () => sessions,
    providers: { get: (id) => kinds.get(id) },
    installed: async () => [...kinds].map(([id, kind]) => ({ id, kind, configured: '', choices: [{ id: `${id}-1`, label: `${id}-1` }] })),
    start: async () => ({ refused: 'not started in this test' }),
    now: () => T0,
    ...extra,
  });
}

describe('Handoffs', () => {
  it('carries an earlier session it cannot read with why, and refuses when the latest that started cannot be read', async () => {
    const sessions = [session('s1', 'beta', 'b1'), session('s2', 'acme', 'a1'), session('s3', 'acme', null)];
    const said = [{ role: 'user' as const, text: 'Hi' }];

    expect(await handoffs(sessions, { b1: { error: 'gone' }, a1: said }).preview(4)).toMatchObject({ messages: 1, targets: [{ id: 'beta beta-1' }] });
    expect(await handoffs(sessions, { b1: said, a1: { error: 'Claude Code has no transcript.' } }).preview(4)).toEqual({ refused: 'The messages of the Acme session could not be read: Claude Code has no transcript.' });
    expect(await handoffs([session('s3', 'acme', null)], {}).preview(4)).toEqual({ refused: 'The work item has no session to continue from.' });
  });

  it('chooses no target that does not fit, and refuses to continue on it', async () => {
    const big = [{ role: 'assistant' as const, text: 'x'.repeat(4_000) }];
    const tight = handoffs([session('s1', 'acme', 'a1')], { a1: big }, 1_000);

    expect(await tight.preview(4)).toMatchObject({ tokens: expect.any(Number), targets: [{ id: 'beta beta-1', fits: false }], chosen: 'beta beta-1' });
    expect(await tight.continue(4, 'beta', 'beta-1', null, () => {})).toEqual({ refused: expect.stringMatching(/^About [\d,]+ tokens of messages; Beta's 1,000 takes at most 700, keeping 30%/) });
  });

  it("continues a conversation longer than the target's window, reading first what the window takes, and tells the new session to read through that part", async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'volant-handoff-'));
    const prompts: string[] = [];
    // 40 messages of about 4,000 tokens each, against Beta's window of 60,000, which takes 42,000 with the margin.
    const long = Array.from({ length: 40 }, (_, i): CarriedEntry => ({ role: i % 2 === 0 ? 'user' : 'assistant', text: `Message ${i}. ${'x'.repeat(16_000)}` }));
    const start = async (_workItemId: number, prompt: string) => (prompts.push(prompt), { sessionId: 'n1' });

    cleanup.push(cwd);

    const narrow = handoffs([{ ...session('s1', 'acme', 'a1'), cwd }], { a1: long }, 60_000, { start });
    const preview = await narrow.preview(4);

    expect(preview).toMatchObject({ targets: [{ fits: true, text: expect.stringMatching(/^About [\d,]+ tokens of messages; the new session reads about 4\d,\d00 first, the user's messages ahead/) }], chosen: 'beta beta-1' });
    expect((preview as { tokens: number }).tokens).toBeGreaterThan(160_000);
    expect(await narrow.continue(4, 'beta', 'beta-1', null, () => {})).toEqual({ sessionId: 'n1' });

    const [, path, through] = /First read (.+?\.md) through line (\d+):/.exec(prompts[0]!)!;
    const lines = readFileSync(path!, 'utf8').split('\n');

    expect(lines.slice(Number(through), Number(through) + 2)).toEqual(['', '## Left out above']);
    expect(Math.ceil(lines.slice(0, Number(through)).join('\n').length / 4)).toBeLessThanOrEqual(42_000);
  });

  it('writes each handoff in the same minute to its own file, and refuses when a session started or a copy was made while it read them', async () => {
    const cwd = mkdtempSync(join(tmpdir(), 'volant-handoff-'));
    const prompts: string[] = [];
    const sessions = [{ ...session('s1', 'acme', 'a1'), cwd }];
    const said = { a1: [{ role: 'user' as const, text: 'Hi' }] };
    const start = async (_workItemId: number, prompt: string) => (prompts.push(prompt), { sessionId: `n${prompts.length}` });

    cleanup.push(cwd);

    const twice = handoffs(sessions, said, 1_000, { start });

    expect(await twice.continue(4, 'beta', 'beta-1', null, () => {})).toEqual({ sessionId: 'n1' });
    expect(await twice.continue(4, 'beta', 'beta-1', null, () => {})).toEqual({ sessionId: 'n2' });

    const folder = join(cwd, '.wip', 'artifacts', 'w4');

    expect(readdirSync(folder).sort()).toEqual(['handoff-2026-12-11-1000-2.md', 'handoff-2026-12-11-1000.md']);
    expect(prompts.map((prompt) => /First read (.+?\.md):/.exec(prompt)![1])).toEqual([join(folder, 'handoff-2026-12-11-1000.md'), join(folder, 'handoff-2026-12-11-1000-2.md')]);
    expect(readFileSync(join(folder, 'handoff-2026-12-11-1000.md'), 'utf8')).toContain('Hi');

    // Another page starts a session while the transcript is read: nothing is stopped or started.
    const growing = [...sessions];
    const changing = new Handoffs({
      sessionsFor: () => [...growing],
      providers: { get: () => ({ label: 'Acme', exportConversation: async () => (growing.push({ ...session('s2', 'acme', 'a2'), cwd }), said.a1), contextWindow: async () => 1_000 }) as unknown as ProviderKind },
      installed: async () => [{ id: 'beta', kind: { label: 'Beta', contextWindow: async () => 1_000 } as unknown as ProviderKind, configured: '', choices: [{ id: 'beta-1', label: 'beta-1' }] }],
      start,
      now: () => T0,
    });

    expect(await changing.continue(4, 'beta', 'beta-1', null, () => {})).toEqual({ refused: "The work item's sessions changed while Volant Code read them. Open Continue on another provider… again." });
    expect(prompts).toHaveLength(2);
  });
});
