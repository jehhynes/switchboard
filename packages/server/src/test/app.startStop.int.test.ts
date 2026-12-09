import { join } from 'node:path';
import { claude } from '@volant/claude';
import { AppServer, codex } from '@volant/codex';
import type { Json } from '@volant/codex';
import { Store } from '../db/store.js';
import type { SessionRunner, SessionTarget, StartAction } from '@volant/domain/contract/provider';
import { NEW_SESSION } from '@volant/shared/routes/newSessionRoutes';
import { ROW_ACTION } from '@volant/shared/routes/workItemActionRoutes';
import { SELECT } from '@volant/shared/routes/selectionRoutes';
import { PAGE_LIST } from '@volant/shared/routes/listHeaderRoutes';
import { describe, expect, it, vi } from 'vitest';
import { withinTest } from '../../../../tools/vitest-wait.js';
import { createServerApp } from '../root.js';
import { appServerRunner } from './helpers.js';
import { useAppHome, closers, noCli, routeOf, temp, writeSettings } from './appFixtures.js';
import { testRoot } from './roots.js';
import { useServicesHome, deferred, fakeRunner } from './servicesFixtures.js';
import { BUILT_IN_CODE_HOSTS, BUILT_IN_PLUGINS } from './sourcePlugins.js';

useAppHome();
useServicesHome();

/** Where a test holds a start: before its process is spawned, or once spawned, while the start checks it before answering. */
type Phase = 'pre-spawn' | 'spawn';
type Provider = 'claude' | 'codex';

/**
 * The page's New session start of `provider` with its start held at `phase`, through the page routes with the worker-built view, as the live check
 * ran it: the start is accepted, the page selects the work item, and Stop arrives while the start has not answered.
 */
async function heldStart(provider: Provider, phase: Phase) {
  writeSettings({ sessions: { installHooks: true }, sources: { adhoc: { repoRoot: temp.home } } });

  const hold = deferred();
  const reached = deferred();
  const spawned: string[] = [];
  const stops: SessionTarget[] = [];
  // The processes the starts spawned that still run, by the launch a held Claude session runs under or the thread a Codex session runs as.
  const live = new Set<string>();
  const key = (target: { launchId?: string | null; shortId: string | null }) => (provider === 'codex' ? target.shortId : target.launchId) ?? '';
  const base = provider === 'claude' ? fakeRunner() : appServerRunner();
  const runner: SessionRunner = {
    ...base,
    start: async (action: StartAction) => {
      if (phase === 'pre-spawn') {
        reached.resolve();
        await hold.promise;
      }

      const result = await base.start(action);

      spawned.push(action.sessionId);

      if (!('error' in result)) {
        live.add(key(result));
      }

      if (phase === 'spawn') {
        reached.resolve();
        await hold.promise;
      }

      return result;
    },
    // A stop ends only the process it targets, as the holder's kill under a launch and Codex's end of a thread do.
    stop: async (target) => {
      stops.push(target);
      live.delete(key(target));
      return null;
    },
  };
  const { script, contributions } = await testRoot('builtInRoot.mjs');
  const app = await createServerApp({
    contributions: {
      ...contributions,
      providers: [
        ['claude', claude(provider === 'claude' ? { runner } : {})],
        ['codex', codex({ thread: provider === 'codex' ? runner : appServerRunner(), trust: async () => null })],
      ],
    },
    sourcePlugins: BUILT_IN_PLUGINS,
    codeHosts: BUILT_IN_CODE_HOSTS,
    home: temp.home,
    log: () => {},
    deps: { exec: noCli, osHome: temp.home, newSessionId: () => 's1' },
    snapshotWorker: script,
  });

  closers.push(() => app.close());
  // A start the test leaves held would hold the server's close.
  closers.push(() => hold.resolve());

  const store = Store.open(join(temp.home, '.volant', 'volant.db'));

  closers.push(() => store.close());

  // The page's sign-in, which a New session request is kept by.
  const page = app.page!.opened(false, false, 'sign-in-a');
  let ops = 0;
  const started = await routeOf(app, NEW_SESSION.path)({ pageKey: page, opId: `new-${++ops}`, folder: temp.home, provider, model: null, prompt: 'Reply with the word OK and nothing else.', run: 'now' });

  expect(started).toMatchObject({ status: 200, body: { run: 'now' } });

  const workItemId = (started.body as { workItemId: number }).workItemId;
  const { scopeGen } = (await routeOf(app, SELECT.path)({ pageKey: page, opId: `select-${++ops}`, workItemId })).body as { scopeGen: number };
  const pressStop = () => routeOf(app, ROW_ACTION.path)({ pageKey: page, scopeGen, opId: `stop-${++ops}`, workItemId, id: 'stop' });
  const offers = async () => ((await routeOf(app, PAGE_LIST.path)({ pageKey: page })).body as { groups: { rows: { workItemId: number | null; actions: { id: string }[] }[] }[] }).groups.flatMap((group) => group.rows).find((row) => row.workItemId === workItemId)!.actions.map((action) => action.id);

  return { app, store, workItemId, hold, reached, spawned, stops, live, pressStop, offers };
}

describe('Stop while a New session start runs, through the page with the snapshot worker (architecture.md § Held Claude sessions, Resume serialization)', () => {
  describe.each<Provider>(['claude', 'codex'])('%s', (provider) => {
    it.each<Phase>(['pre-spawn', 'spawn'])('ends the session with one Stop pressed once during the start (%s), and kills the process the start spawned', async (phase) => {
      const h = await heldStart(provider, phase);

      // The live check's Stop came 26-34 ms after the start was accepted, while the start had not answered.
      await h.reached.promise;
      expect(h.spawned).toEqual(phase === 'spawn' ? ['s1'] : []);
      // The page's list, which the snapshot worker builds, offers Stop while the start runs.
      await vi.waitFor(async () => expect(await h.offers()).toContain('stop'), withinTest());
      expect(await h.pressStop()).toEqual({ status: 200, body: { done: true } });
      h.hold.resolve();

      // The start goes on and spawns; what it spawned is stopped by the launch it started under, and the work item settles as stopped.
      await vi.waitFor(() => expect(h.store.work.workItem(h.workItemId)).toMatchObject({ status: 'blocked', error: 'Stopped by you.' }), withinTest());
      await h.app.activity.settled();
      expect(h.spawned).toEqual(['s1']);
      expect(h.stops.map((target) => target.sessionId)).toEqual(['s1']);
      expect(h.live.size).toBe(0);
      expect(h.store.sessions.session('s1')).toMatchObject({ state: 'ended', outcome: 'stopped' });
      await vi.waitFor(async () => expect(await h.offers()).not.toContain('stop'), withinTest());
    });

    it('accepts every Stop pressed every 10 ms from the start until it answers, as the live check pressed them', async () => {
      const h = await heldStart(provider, 'pre-spawn');
      const answers: unknown[] = [];

      await h.reached.promise;

      for (let i = 0; i < 5; i++) {
        answers.push(await h.pressStop());
        await new Promise((resolve) => setTimeout(resolve, 10));
      }

      expect(answers).toEqual(Array.from({ length: 5 }, () => ({ status: 200, body: { done: true } })));
      h.hold.resolve();
      await vi.waitFor(() => expect(h.store.work.workItem(h.workItemId)).toMatchObject({ status: 'blocked', error: 'Stopped by you.' }), withinTest());
      await h.app.activity.settled();
      expect(h.stops.map((target) => target.sessionId)).toContain('s1');
      expect(h.spawned).toEqual(['s1']);
      expect(h.live.size).toBe(0);
      expect(h.store.sessions.session('s1')).toMatchObject({ state: 'ended', outcome: 'stopped' });
    });
  });
});

/**
 * Codex's daemon for one thread, as the live check met it: the thread's rollout stays empty from its first turn's start until `refusals` reads of
 * it after Stop was pressed have been refused with the daemon's error, so the Stop's first read is always refused.
 */
function codexDaemon(refusals: number) {
  const sent: Json[] = [];
  let turned = false;
  let stopPressed = false;
  let refused = 0;
  let interrupted = false;
  const appServer = new AppServer({
    codexPath: () => 'unused',
    codexHome: join(temp.home, '.codex'),
    env: {},
    log: () => {},
    connect: async (receive) => ({
      close: () => {},
      send: (message: Json) => {
        sent.push(message);
        if (message['id'] === undefined || message['method'] === undefined) return;
        const reply = (result: Json) => queueMicrotask(() => receive({ id: message['id'], result }));
        const refuse = (text: string) => queueMicrotask(() => receive({ id: message['id'], error: { message: text } }));
        const notify = (method: string, params: Json) => queueMicrotask(() => receive({ method, params }));

        switch (message['method']) {
          case 'thread/start':
            return reply({ thread: { id: 'thread-1', status: { type: 'idle' } } });
          case 'turn/start':
            turned = true;
            notify('turn/started', { threadId: 'thread-1', turn: { id: 'turn-1', status: 'inProgress' } });
            return reply({ turn: { id: 'turn-1', status: 'inProgress', items: [] } });
          case 'thread/read':
            if (!turned || !stopPressed || refused < refusals) {
              if (stopPressed) refused++;
              const rollout = join(temp.home, '.codex', 'sessions', 'rollout-thread-1.jsonl');

              return refuse(`failed to read thread: thread-store internal error: failed to read session metadata ${rollout}: rollout at ${rollout} is empty`);
            }
            return reply({ thread: { id: 'thread-1', status: interrupted ? { type: 'idle' } : { type: 'active', activeFlags: [] } } });
          case 'thread/turns/list':
            return reply({ data: [{ id: 'turn-1', status: interrupted ? 'interrupted' : 'inProgress', items: [] }] });
          case 'turn/interrupt':
            interrupted = true;
            notify('turn/completed', { threadId: 'thread-1', turn: { id: 'turn-1', status: 'interrupted', items: [] } });
            return reply({});
          default:
            return reply({});
        }
      },
    }),
  });

  closers.push(() => appServer.close());

  return { appServer, sent, interrupted: () => interrupted, refused: () => refused, pressStop: () => { stopPressed = true; } };
}

/** A Codex New session start through the page against `daemon`, selected, with Stop pressed 30 ms after the start was accepted, as the live check did. */
async function codexStartStopped(daemon: ReturnType<typeof codexDaemon>) {
  writeSettings({ sessions: { installHooks: true }, sources: { adhoc: { repoRoot: temp.home } } });

  const logs: string[] = [];
  const { script, contributions } = await testRoot('builtInRoot.mjs');
  const app = await createServerApp({
    contributions: { ...contributions, providers: [['claude', claude({ runner: fakeRunner() })], ['codex', codex({ appServer: daemon.appServer, trust: async () => null })]] },
    sourcePlugins: BUILT_IN_PLUGINS,
    codeHosts: BUILT_IN_CODE_HOSTS,
    home: temp.home,
    log: (line) => logs.push(line),
    deps: { exec: noCli, osHome: temp.home, newSessionId: () => 's1' },
    snapshotWorker: script,
  });

  closers.push(() => app.close());

  const store = Store.open(join(temp.home, '.volant', 'volant.db'));

  closers.push(() => store.close());

  const page = app.page!.opened(false, false, 'sign-in-a');
  const started = await routeOf(app, NEW_SESSION.path)({ pageKey: page, opId: 'new-1', folder: temp.home, provider: 'codex', model: null, prompt: 'Reply with the word OK and nothing else.', run: 'now' });
  const workItemId = (started.body as { workItemId: number }).workItemId;
  const { scopeGen } = (await routeOf(app, SELECT.path)({ pageKey: page, opId: 'select-1', workItemId })).body as { scopeGen: number };

  await new Promise((resolve) => setTimeout(resolve, 30));
  daemon.pressStop();

  const stopped = await routeOf(app, ROW_ACTION.path)({ pageKey: page, scopeGen, opId: 'stop-1', workItemId, id: 'stop' });

  return { app, store, logs, workItemId, stopped };
}

describe('Stop right after a Codex start, through the page', () => {
  it("ends the session with one Stop 30 ms after the start while the thread's rollout is still empty", async () => {
    const daemon = codexDaemon(3);
    const h = await codexStartStopped(daemon);

    expect(h.stopped).toEqual({ status: 200, body: { done: true } });
    await vi.waitFor(() => expect(h.store.work.workItem(h.workItemId)).toMatchObject({ status: 'blocked', error: 'Stopped by you.' }), withinTest());
    await h.app.activity.settled();
    expect(daemon.refused()).toBe(3);
    expect(daemon.sent.filter((m) => m['method'] === 'turn/interrupt').map((m) => m['params'])).toEqual([{ threadId: 'thread-1', turnId: 'turn-1' }]);
    expect(daemon.sent.some((m) => m['method'] === 'thread/unsubscribe')).toBe(true);
    expect(h.store.sessions.session('s1')).toMatchObject({ state: 'ended', outcome: 'stopped' });
  }, 15_000);

  it('writes a Stop that still fails when the wait for the rollout ends to the server log, and leaves the session live', async () => {
    const daemon = codexDaemon(Infinity);
    const h = await codexStartStopped(daemon);

    await vi.waitFor(() => expect(h.logs.some((line) => /stop of session s1 \(thread-1\) failed: .*rollout at .* is empty/.test(line))).toBe(true), { timeout: 10_000 });
    await h.app.activity.settled();
    expect(daemon.interrupted()).toBe(false);
    expect(h.store.sessions.session('s1')?.state).not.toBe('ended');
    expect(h.store.work.workItem(h.workItemId)?.error).toMatch(/^Stop failed: .*rollout at .* is empty/);
  }, 15_000);
});
