import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { recordPath } from '@switchboard/holder';
import type { SessionEntry } from '@switchboard/holder';
import type { Session, SessionOps } from '@switchboard/core';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HeldSessions } from '../heldSessions.js';
import type { HeldSessionsDeps } from '../heldSessions.js';
import type { HolderFound } from '../holder.js';

const T0 = Date.UTC(2026, 0, 1);
const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** A provider's session operations written as a class, as a provider registered at run time may write them: `closeConsole` reads `this`. */
class ConsoleOps implements SessionOps {
  readonly closed: string[] = [];

  constructor(private readonly sessionId: string) {}

  closeConsole(): Promise<void> {
    this.closed.push(this.sessionId);
    return Promise.resolve();
  }
}

function held(session: Session, ops: SessionOps): { held: HeldSessions; tracked: Promise<void>[] } {
  const folder = mkdtempSync(join(tmpdir(), 'switchboard-held-'));
  const entry: SessionEntry = { session: session.id, label: 'l', pid: 900, cwd: 'D:/repo', startedAt: T0, lastInputAt: null, lastOutputAt: null, exitedAt: null, exitCode: null, clients: 0, memoryBytes: null };
  const found: HolderFound = { holder: { list: async () => [entry] } as unknown as Extract<HolderFound, { holder: unknown }>['holder'] };
  const tracked: Promise<void>[] = [];

  folders.push(folder);
  writeFileSync(recordPath(folder), '{}');

  const deps: HeldSessionsDeps = {
    holder: { connected: () => null, installed: () => null, find: async () => found, record: () => null, restart: async () => ({ error: 'unused' }) },
    switchboardFolder: folder,
    nodePath: () => 'node',
    store: { sessions: { session: (id) => (id === session.id ? session : null) }, work: { workItem: () => null, ticket: () => null } },
    lanes: { ending: () => false, afterEnd: async () => {}, isResuming: () => false, resumeOf: () => undefined, unreserve: () => {} },
    ops: () => ops,
    orphanConsole: () => null,
    stop: () => 'The flow stop is not this test.',
    kill: async () => null,
    end: async (_id, work) => work(),
    track: (_reason, work) => void tracked.push(work()),
    changed: () => {},
    now: () => T0,
    log: vi.fn(),
  };

  return { held: new HeldSessions(deps), tracked };
}

const session = (patch: Partial<Session>): Session => ({ id: 's1', workItemId: 7, state: 'idle', released: false, retiredIds: [], nativeSessionId: 'thread-1', shortId: 'thread-1', ...patch }) as Session;

describe('a Console terminal through its provider (PRD R107)', () => {
  it("ends a session's Console terminal on a holder Stop through the provider's own operations, which may read their object", async () => {
    const ops = new ConsoleOps('s1');
    const { held: sessions } = held(session({}), ops);

    expect(await sessions.stop('s1')).toEqual({ stopped: 's1' });
    expect(ops.closed).toEqual(['s1']);
  });

  it("ends again the Console terminal of an ended session that the holder still lists, through the provider's own operations", async () => {
    const ops = new ConsoleOps('s1');
    const { held: sessions, tracked } = held(session({ state: 'ended' }), ops);

    await sessions.read();
    await Promise.all(tracked);
    expect(ops.closed).toEqual(['s1']);
  });
});
