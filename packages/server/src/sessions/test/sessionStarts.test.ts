import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { registry } from '@switchboard/core';
import type { FlowEvent, ProviderKind, Reconciled, Session, StartAction, StartResult, StopFailure } from '@switchboard/core';
import { SessionLanes } from '../lanes.js';
import { SessionStarts, folderRefusal } from '../sessionStarts.js';

const session = (id: string, patch: Partial<Session> = {}): Session => ({ id, workItemId: 1, provider: 'acme', state: 'starting', shortId: null, ...patch }) as Session;
const action = (patch: Partial<StartAction> = {}): StartAction =>
  ({ type: 'start-session', sessionId: 's1', workItemId: 1, kind: 'task', provider: 'acme', cwd: tmpdir(), prompt: 'p', contract: 'c', name: 'n', permissionMode: 'auto', model: null, ...patch }) as StartAction;

/** A provider whose start, reconcile and legacy ends a test sets; its stop records each target and settles it. */
function provider(patch: Partial<ProviderKind> = {}) {
  const stops: unknown[] = [];
  const kind = {
    start: vi.fn(async (): Promise<StartResult> => ({ shortId: 'short-1', nativeSessionId: 'native-1' })),
    reconcile: vi.fn(async (): Promise<Reconciled[]> => []),
    stopTarget: (stored: Session) => ({ sessionId: stored.id, provider: stored.provider, shortId: stored.shortId }),
    stop: async (target: unknown, settle: (failure: StopFailure | null) => Promise<void>) => {
      stops.push(target);
      await settle(null);
    },
    ...patch,
  };

  return { kind, stops };
}

/** SessionStarts over stored sessions and the providers given, recording what it sends, logs and writes. */
function starts(stored: Session[], providers: Record<string, ReturnType<typeof provider>['kind']>, lanes = new SessionLanes(), checkFolder: (path: string) => string | null = (path) => folderRefusal(path)) {
  const sessions = new Map(stored.map((one) => [one.id, one]));
  const sent: FlowEvent[] = [];
  /** The starts it could not confirm, which it sends apart from what came of them. */
  const unconfirmed: FlowEvent[] = [];
  const logs: string[] = [];
  /** The lines logged as errors. */
  const errorLines: string[] = [];
  const state = { stopped: false };
  const registered = registry<ProviderKind>();

  for (const [id, kind] of Object.entries(providers)) registered.add(id, kind as unknown as ProviderKind);

  const subject = new SessionStarts({
    providers: registered,
    sessions: { session: (id) => sessions.get(id) ?? null, activeSessions: () => [...sessions.values()].filter((one) => one.state !== 'ended') },
    lanes,
    send: (event) => void (event.type === 'session-start-unconfirmed' ? unconfirmed : sent).push(event),
    stopped: () => state.stopped,
    log: (line, level) => {
      logs.push(line);
      if (level === 'error') errorLines.push(line);
    },
    checkFolder,
  });

  return { subject, sessions, sent, unconfirmed, logs, errorLines, state, lanes };
}

describe('SessionStarts.start (PRD R22, R41, R120)', () => {
  it('sends what the provider started, with its launch and the prompt it waits on', async () => {
    const acme = provider({ start: vi.fn(async () => ({ shortId: 'short-1', nativeSessionId: 'native-1', launchId: 'launch-1', startPrompt: 'Trust this folder?' })) });
    const { subject, sent } = starts([session('s1')], { acme: acme.kind });

    await subject.start(action());

    expect(acme.kind.start).toHaveBeenCalledWith(action());
    expect(sent).toEqual([{ type: 'session-started', sessionId: 's1', nativeSessionId: 'native-1', shortId: 'short-1', startPrompt: 'Trust this folder?', launchId: 'launch-1' }]);
  });

  it('fails a start without the clone its folder names, one in a provider not registered, and one whose provider throws or refuses', async () => {
    const root = mkdtempSync(join(tmpdir(), 'switchboard-starts-'));
    const throwing = provider({ start: vi.fn(() => Promise.reject(new Error('The holder record is unreadable.'))) });
    const refusing = provider({ start: vi.fn(async () => ({ error: 'No such model.' })) });
    const { subject, sent, logs, errorLines } = starts([session('s1'), session('s2', { provider: 'refusing' })], { acme: throwing.kind, refusing: refusing.kind });

    try {
      await subject.start(action({ cwd: root, clone: 'acme/widgets' }));
      mkdirSync(join(root, '.git'));
      await subject.start(action({ cwd: root, clone: 'acme/widgets', provider: 'gone' }));
      await subject.start(action());
      await subject.start(action({ sessionId: 's2', provider: 'refusing' }));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }

    expect(sent).toEqual([
      { type: 'session-start-failed', sessionId: 's1', message: `No clone of acme/widgets at ${root}.` },
      { type: 'session-start-failed', sessionId: 's1', message: 'The session could not start: gone is not a provider.' },
      { type: 'session-start-failed', sessionId: 's1', message: 'The session could not start: The holder record is unreadable.' },
      { type: 'session-start-failed', sessionId: 's2', message: 'No such model.' },
    ]);
    // Each failure is a server.log line naming the session, which the log labels with its work item.
    expect(logs).toEqual([
      `session s1 did not start: No clone of acme/widgets at ${root}.`,
      'session s1 did not start: The session could not start: gone is not a provider.',
      'session s1 did not start: The session could not start: The holder record is unreadable.',
      'session s2 did not start: No such model.',
    ]);
    expect(errorLines).toEqual(logs);
    expect(throwing.kind.start).toHaveBeenCalledTimes(1);
  });

  it('fails a start in a folder that no longer exists, naming it, before the provider makes anything under it', async () => {
    const root = mkdtempSync(join(tmpdir(), 'switchboard-starts-'));
    const gone = join(root, 'deleted');
    const acme = provider();
    const { subject, sent, logs, errorLines } = starts([session('s1'), session('s2', { state: 'ended' })], { acme: acme.kind });

    try {
      // A session a stop ended first is not failed again for its folder.
      await subject.start(action({ sessionId: 's2', cwd: gone }));
      logs.length = 0;
      await subject.start(action({ cwd: gone }));
      expect(existsSync(gone)).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }

    expect(acme.kind.start).not.toHaveBeenCalled();
    expect(sent).toEqual([{ type: 'session-start-failed', sessionId: 's1', message: `The folder ${gone} does not exist.` }]);
    expect(logs).toEqual([`session s1 did not start: The folder ${gone} does not exist.`]);
    expect(errorLines).toEqual(logs);
  });

  it('fails a start in a file, saying it is not a folder', async () => {
    const root = mkdtempSync(join(tmpdir(), 'switchboard-starts-'));
    const file = join(root, 'notes.txt');
    const acme = provider();
    const { subject, sent } = starts([session('s1')], { acme: acme.kind });

    try {
      writeFileSync(file, 'x');
      await subject.start(action({ cwd: file }));
    } finally {
      rmSync(root, { recursive: true, force: true });
    }

    expect(acme.kind.start).not.toHaveBeenCalled();
    expect(sent).toEqual([{ type: 'session-start-failed', sessionId: 's1', message: `${file} is not a folder.` }]);
  });

  it('fails a start whose folder cannot be read, with the reason the file system gave', async () => {
    const acme = provider();
    const { subject, sent } = starts([session('s1')], { acme: acme.kind }, new SessionLanes(), (path) =>
      folderRefusal(path, () => {
        throw new Error('ENAMETOOLONG: name too long');
      }),
    );

    await subject.start(action({ cwd: 'D:/long' }));

    expect(acme.kind.start).not.toHaveBeenCalled();
    expect(sent).toEqual([{ type: 'session-start-failed', sessionId: 's1', message: 'The folder D:/long could not be read: ENAMETOOLONG: name too long' }]);
  });

  it('starts nothing for a session Delete removed first, and ends one Delete removed during its start by the target read before it', async () => {
    let finish: (result: StartResult) => void = () => {};
    const acme = provider({ start: vi.fn(() => new Promise<StartResult>((done) => (finish = done))) });
    const { subject, sessions, sent, logs } = starts([session('s1', { shortId: 'early' })], { acme: acme.kind });

    await subject.start(action({ sessionId: 'gone' }));
    expect(logs).toEqual(['session gone was not started: its work item was deleted first']);
    expect(acme.kind.start).not.toHaveBeenCalled();

    const started = subject.start(action());
    sessions.delete('s1');
    finish({ shortId: 'short-1', nativeSessionId: 'native-1' });
    await started;

    expect(acme.stops).toEqual([{ type: 'stop-session', sessionId: 's1', provider: 'acme', shortId: 'short-1', reason: 'operator' }]);
    expect(logs.at(-1)).toBe('session s1 started after its work item was deleted; ended it');
    expect(sent).toEqual([]);
  });

  it('starts nothing for a session a stop the lane ran first ended, or that another launch replaced', async () => {
    const acme = provider();
    const { subject, logs } = starts([session('s1', { state: 'ended' }), session('s2', { launchId: 'launch-2' })], { acme: acme.kind });

    await subject.start(action());
    await subject.start(action({ sessionId: 's2', launchId: 'launch-1' }));
    expect(acme.kind.start).not.toHaveBeenCalled();
    expect(logs).toEqual(['session s1 was not started: it ended first', 'session s2 was not started: it changed first']);
  });

  it('runs a stop of the session only after its start, so the stop ends what the start started', async () => {
    let finish: (result: StartResult) => void = () => {};
    const acme = provider({ start: vi.fn(() => new Promise<StartResult>((done) => (finish = done))) });
    const { subject, sent, lanes } = starts([session('s1')], { acme: acme.kind });
    const seen: FlowEvent[][] = [];
    const started = subject.start(action());
    const stopped = lanes.run('s1', 'stop', async () => void seen.push([...sent]), () => {});

    await new Promise((resolve) => setImmediate(resolve));
    expect(seen).toEqual([]);
    finish({ shortId: 'short-1', nativeSessionId: 'native-1' });
    await Promise.all([started, stopped]);
    // The stop saw the start's result already sent.
    expect(seen).toEqual([[{ type: 'session-started', sessionId: 's1', nativeSessionId: 'native-1', shortId: 'short-1' }]]);
  });

  it('leaves a start past its deadline unsettled with why, and applies its late result while no later operation started (PRD R43)', async () => {
    let finish: (result: StartResult) => void = () => {};
    const acme = provider({ start: vi.fn(() => new Promise<StartResult>((done) => (finish = done))) });
    const { subject, sent, unconfirmed, logs } = starts([session('s1')], { acme: acme.kind }, new SessionLanes({ deadlines: { start: 5 } }));
    const why = 'The start did not finish within 0.005 seconds; Switchboard checks it again at each roster read.';

    await subject.start(action());
    expect(subject.unsettled('s1')).toBe(true);
    expect(unconfirmed).toEqual([{ type: 'session-start-unconfirmed', sessionId: 's1', message: why }]);
    expect(logs).toEqual([`session s1: ${why}`]);
    finish({ shortId: 'short-1', nativeSessionId: 'native-1' });
    await vi.waitFor(() => expect(sent).toEqual([{ type: 'session-started', sessionId: 's1', nativeSessionId: 'native-1', shortId: 'short-1' }]));
  });

  it('ignores the late result of a start past its deadline after a Console resize took its lane, which is no stop, and leaves it to the roster reads', async () => {
    const finishers: Array<(result: StartResult) => void> = [];
    const acme = provider({ start: vi.fn(() => new Promise<StartResult>((done) => finishers.push(done))) });
    const lanes = new SessionLanes({ deadlines: { start: 5 } });
    const { subject, sent, logs } = starts([session('s1')], { acme: acme.kind }, lanes);

    await subject.start(action());
    // The Console's resize takes the session's lane after the deadline and finds no process yet.
    await lanes.run('s1', 'send', async () => {}, () => {});
    finishers[0]!({ shortId: 'short-1', nativeSessionId: 'native-1' });

    await vi.waitFor(() => expect(logs).toContain('session s1 finished starting after it was decided; its start was ignored'));
    expect(acme.stops).toEqual([]);
    expect(subject.unsettled('s1')).toBe(true);
    expect(sent).toEqual([]);
  });

  it('ends what a start past its deadline started once a stop ended the session or ran for its launch without ending it yet', async () => {
    const finishers: Array<(result: StartResult) => void> = [];
    const acme = provider({ start: vi.fn(() => new Promise<StartResult>((done) => finishers.push(done))) });
    const lanes = new SessionLanes({ deadlines: { start: 5 } });
    const { subject, sessions, sent, logs } = starts([session('s1'), session('s3')], { acme: acme.kind }, lanes);

    await subject.start(action());
    await subject.start(action({ sessionId: 's3' }));
    // After the deadline: a Stop ended s1; a Stop ran for s3's launch and has not ended it, as one that found no process yet, failed or has not
    // answered.
    await lanes.run('s1', 'stop', async () => void sessions.set('s1', session('s1', { state: 'ended' })), () => {});
    await lanes.run('s3', 'stop', async () => subject.stopping('s3', null)(), () => {});
    finishers[0]!({ shortId: 'short-1', nativeSessionId: 'native-1', launchId: 'launch-a' });
    finishers[1]!({ shortId: 'short-3', nativeSessionId: 'native-3' });

    await vi.waitFor(() => expect(acme.stops).toHaveLength(2));
    expect(acme.stops).toEqual([
      { type: 'stop-session', sessionId: 's1', provider: 'acme', shortId: 'short-1', launchId: 'launch-a', reason: 'operator' },
      { type: 'stop-session', sessionId: 's3', provider: 'acme', shortId: 'short-3', reason: 'operator' },
    ]);
    expect(logs).toContain('session s1 finished starting after it ended; ended it');
    expect(logs).toContain('session s3 finished starting after a stop reached it; ended it');
    expect(sent).toEqual([]);
  });

  it('ignores a read asked before a stop ran for the awaited start, so the start ends what it spawned and no read holds the session', async () => {
    const finishers: Array<(result: StartResult) => void> = [];
    let answerRead: (answer: Reconciled[]) => void = () => {};
    const acme = provider({
      start: vi.fn(() => new Promise<StartResult>((done) => finishers.push(done))),
      reconcile: vi.fn(() => new Promise<Reconciled[]>((done) => (answerRead = done))),
    });
    const lanes = new SessionLanes({ deadlines: { start: 5 } });
    const { subject, sent, logs } = starts([session('s1')], { acme: acme.kind }, lanes);

    await subject.start(action());
    // A roster read asks about the unsettled start; then a Stop runs for its launch and finds no process yet.
    const read = subject.retry()!;

    await lanes.run('s1', 'stop', async () => subject.stopping('s1', null)(), () => {});
    // The start answers and its process is ended; the read, which saw the process before, answers after.
    finishers[0]!({ shortId: 'short-1', nativeSessionId: 'native-1' });
    await vi.waitFor(() => expect(acme.stops).toHaveLength(1));
    answerRead([{ sessionId: 's1', started: { shortId: 'short-1', nativeSessionId: 'native-1' } }]);
    await read;

    expect(logs).toContain('session s1 finished starting after a stop reached it; ended it');
    expect(sent).toEqual([]);
  });

  it('asks no provider about a session whose awaited start a stop ran for, so none holds it again, and the start then ends what it spawned', async () => {
    const finishers: Array<(result: StartResult) => void> = [];
    const acme = provider({ start: vi.fn(() => new Promise<StartResult>((done) => finishers.push(done))) });
    const lanes = new SessionLanes({ deadlines: { start: 5 } });
    const { subject, sessions, sent } = starts([session('s1')], { acme: acme.kind }, lanes);

    await subject.start(action());
    // The Stop finished and ended the session while the start is still awaited; a read then finds its turn running and asks to hold it again.
    await lanes.run('s1', 'stop', async () => {
      subject.stopping('s1', null)();
      sessions.set('s1', session('s1', { state: 'ended' }));
    }, () => {});
    await subject.reconcile([sessions.get('s1')!]);
    expect(acme.kind.reconcile).not.toHaveBeenCalled();

    finishers[0]!({ shortId: 'short-1', nativeSessionId: 'native-1' });
    await vi.waitFor(() => expect(acme.stops).toHaveLength(1));
    expect(sent).toEqual([]);
  });

  it('keeps reads off a session until the stop that ends what its late start spawned has ended, so no read holds the process meanwhile', async () => {
    const finishers: Array<(result: StartResult) => void> = [];
    let endCleanup: () => void = () => {};
    const ended: unknown[] = [];
    const acme = provider({
      start: vi.fn(() => new Promise<StartResult>((done) => finishers.push(done))),
      stop: async (target: unknown, settle: (failure: StopFailure | null) => Promise<void>) => {
        ended.push(target);
        await new Promise<void>((done) => (endCleanup = done));
        await settle(null);
      },
    });
    const lanes = new SessionLanes({ deadlines: { start: 5 } });
    const { subject, sessions } = starts([session('s1')], { acme: acme.kind }, lanes);

    await subject.start(action());
    await lanes.run('s1', 'stop', async () => {
      subject.stopping('s1', null)();
      sessions.set('s1', session('s1', { state: 'ended' }));
    }, () => {});
    finishers[0]!({ shortId: 'short-1', nativeSessionId: 'native-1' });

    // The start answered and its cleanup stop is still ending what it spawned.
    await vi.waitFor(() => expect(ended).toHaveLength(1));
    expect(subject.leftOut('s1')).toBe(true);

    endCleanup();
    await vi.waitFor(() => expect(subject.leftOut('s1')).toBe(false));
  });

  it('gives a provider that settles its starts one by one a check that a session a stop ran for since the read asked fails', async () => {
    const checks: boolean[] = [];
    let subject!: SessionStarts;
    const acme = provider({
      start: vi.fn(() => new Promise<StartResult>(() => {})),
      reconcile: vi.fn(async (asked: Session[], current?: (session: Session) => boolean) => {
        checks.push(current!(asked[0]!));
        // A Stop runs for s2's awaited start while the provider settles s1.
        subject.stopping('s2', null);
        checks.push(current!(asked[1]!));
        return [];
      }),
    });
    const lanes = new SessionLanes({ deadlines: { start: 5 } });
    const built = starts([session('s1'), session('s2')], { acme: acme.kind }, lanes);

    subject = built.subject;
    await subject.start(action());
    await subject.start(action({ sessionId: 's2' }));
    await subject.retry();

    expect(checks).toEqual([true, false]);
  });

  it('leaves a start that answered unconfirmed to the reads after a Stop that failed, so a read that finds no process fails it (PRD R43)', async () => {
    const acme = provider({
      start: vi.fn(async () => ({ shortId: 'short-1', nativeSessionId: 'native-1', pending: 'The holder did not confirm the start.' })),
      reconcile: vi.fn(async (asked: Session[]) => asked.map((one) => ({ sessionId: one.id, failed: 'The terminal holder does not hold the session.' }))),
    });
    const lanes = new SessionLanes();
    const { subject, sent } = starts([session('s1')], { acme: acme.kind }, lanes);

    await subject.start(action());
    // A Stop runs for the still-starting session and fails, leaving it starting.
    await lanes.run('s1', 'stop', async () => subject.stopping('s1', null)(), () => {});
    await subject.retry();

    expect(sent).toEqual([{ type: 'session-start-failed', sessionId: 's1', message: 'The terminal holder does not hold the session.' }]);
  });

  it('ends what a late start started when a roster read failed the start meanwhile, and ignores a late result for a session it started', async () => {
    const finishers: Array<(result: StartResult) => void> = [];
    const acme = provider({ start: vi.fn(() => new Promise<StartResult>((done) => finishers.push(done))) });
    const { subject, sessions, sent, logs } = starts([session('s1'), session('s2')], { acme: acme.kind }, new SessionLanes({ deadlines: { start: 5 } }));

    await subject.start(action());
    await subject.start(action({ sessionId: 's2' }));
    sessions.set('s1', session('s1', { state: 'ended' }));
    sessions.set('s2', session('s2', { state: 'running', shortId: 'short-2' }));
    finishers[0]!({ shortId: 'short-1', nativeSessionId: 'native-1' });
    finishers[1]!({ error: 'No such model.' });

    await vi.waitFor(() => expect(acme.stops).toEqual([{ type: 'stop-session', sessionId: 's1', provider: 'acme', shortId: 'short-1', reason: 'operator' }]));
    await vi.waitFor(() => expect(logs).toContain('session s2 finished starting after it was decided; its start was ignored'));
    expect(sent).toEqual([]);
  });

  it('keeps a start its provider could not confirm starting, with why on its work item, and asks the provider again at the next retry (PRD R43)', async () => {
    const acme = provider({
      start: vi.fn(async () => ({ shortId: 'short-1', nativeSessionId: 'native-1', pending: 'The holder did not confirm the start.' })),
      reconcile: vi.fn(async (asked: Session[]) => asked.map((one) => ({ sessionId: one.id, started: { shortId: 'short-1', nativeSessionId: 'native-1' } }))),
    });
    const { subject, sent, unconfirmed } = starts([session('s1')], { acme: acme.kind });

    expect(subject.retry()).toBeNull();
    await subject.start(action());

    expect(sent).toEqual([]);
    expect(unconfirmed).toEqual([{ type: 'session-start-unconfirmed', sessionId: 's1', message: 'The holder did not confirm the start.' }]);
    expect(subject.unsettled('s1')).toBe(true);

    await subject.retry();
    expect(acme.kind.reconcile).toHaveBeenCalledWith([session('s1')], expect.any(Function));
    expect(sent).toEqual([{ type: 'session-started', sessionId: 's1', shortId: 'short-1', nativeSessionId: 'native-1' }]);
    expect(subject.unsettled('s1')).toBe(false);
    expect(subject.retry()).toBeNull();
  });
});

describe('SessionStarts at the server start (PRD R43, R93, R107)', () => {
  it('settles through each provider only the starts the stopped server left, and sends nothing else', async () => {
    const stored = [session('s1', { state: 'running' }), session('s2'), session('s3', { provider: 'other' })];
    const acme = provider();
    const other = provider({ reconcile: vi.fn(async (asked: Session[]) => asked.map((one) => ({ sessionId: one.id, failed: 'The server stopped while the session was starting.' }))) });
    const { subject, sent, logs, errorLines } = starts(stored, { acme: acme.kind, other: other.kind });

    await subject.startup();

    expect(sent).toEqual([{ type: 'session-start-failed', sessionId: 's3', message: 'The server stopped while the session was starting.' }]);
    expect(logs).toEqual(['session s3 did not start: The server stopped while the session was starting.']);
    expect(errorLines).toEqual(logs);
    expect(acme.kind.reconcile).toHaveBeenCalledWith([stored[1]], expect.any(Function));
    expect(other.kind.reconcile).toHaveBeenCalledWith([stored[2]], expect.any(Function));
  });

  it('leaves an active session of a provider not registered as it is, and sends nothing when no start was left', async () => {
    const { subject, sent } = starts([session('s1', { provider: 'gone', state: 'running' })], { acme: provider().kind });

    await subject.startup();
    expect(sent).toEqual([]);
  });

  it("applies each provider's answer as it comes, neither waiting for a slower provider nor lost when another fails", async () => {
    let answer: (results: Reconciled[]) => void = () => {};
    const slow = provider({ reconcile: vi.fn(() => new Promise<Reconciled[]>((done) => (answer = done))) });
    const quick = provider({ reconcile: vi.fn(async (asked: Session[]) => asked.map((one) => ({ sessionId: one.id, failed: 'Gone.' }))) });
    const failing = provider({ reconcile: vi.fn(() => Promise.reject(new Error('The daemon is not answering.'))) });
    const stored = [session('s1'), session('s2', { provider: 'quick' }), session('s3', { provider: 'failing' })];
    const { subject, sent } = starts(stored, { acme: slow.kind, quick: quick.kind, failing: failing.kind });

    const settled = subject.reconcile(stored);
    await expect(settled).rejects.toThrow('The daemon is not answering.');
    expect(sent).toEqual([{ type: 'session-start-failed', sessionId: 's2', message: 'Gone.' }]);

    answer([{ sessionId: 's1', failed: 'Lost.' }]);
    await new Promise((resolve) => setImmediate(resolve));
    expect(sent).toEqual([
      { type: 'session-start-failed', sessionId: 's2', message: 'Gone.' },
      { type: 'session-start-failed', sessionId: 's1', message: 'Lost.' },
    ]);
  });

  it('shows a start it cannot settle yet once per reason, drops a result for a session no longer starting, and sends nothing once the server stopped', async () => {
    const answers: Reconciled[][] = [
      [{ sessionId: 's1', pending: 'The holder is not answering.', attention: true }, { sessionId: 's2', started: { shortId: 'short-2', nativeSessionId: 'native-2' } }],
      [{ sessionId: 's1', pending: 'The holder is not answering.' }],
      [{ sessionId: 's1', failed: 'Gone.' }],
    ];
    const acme = provider({ reconcile: vi.fn(async () => answers.shift()!) });
    const { subject, sessions, sent, logs, state } = starts([session('s1'), session('s2', { state: 'ended' })], { acme: acme.kind });

    await subject.reconcile([...sessions.values()]);
    await subject.retry();

    expect(sent).toEqual([{ type: 'session-start-pending', sessionId: 's1', message: 'The holder is not answering.' }]);
    expect(logs).toEqual(['session s1 left starting by the server that stopped is not settled yet: The holder is not answering.']);

    state.stopped = true;
    await subject.retry();
    expect(sent).toHaveLength(1);
    expect(subject.unsettled('s1')).toBe(true);
  });
});
