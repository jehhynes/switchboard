import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { heldRecord } from '@volant/claude';
import { Store } from '../db/store.js';
import type { SessionRunner } from '@volant/domain/contract/provider';
import { ROW_ACTION } from '@volant/shared/routes/workItemActionRoutes';
import { PAGE_LIST } from '@volant/shared/routes/listHeaderRoutes';
import { SELECT } from '@volant/shared/routes/selectionRoutes';
import { RESUME } from '@volant/shared/routes/sessionInputRoutes';
import { recordPath } from '@volant/holder';
import type { SessionEntry } from '@volant/holder';
import { describe, expect, it, vi } from 'vitest';
import { withinTest } from '../../../../tools/vitest-wait.js';
import { createServerApp } from '../root.js';
import type { HolderConnection } from '../sessions/holder.js';
import { useAppHome, closers, fakeProviders, noCli, routeOf, temp, writeSettings } from './appFixtures.js';
import { testRoot } from './roots.js';
import { useServicesHome, deferred, fakeRunner } from './servicesFixtures.js';
import { BUILT_IN_CODE_HOSTS, BUILT_IN_PLUGINS } from './sourcePlugins.js';

useAppHome();
useServicesHome();

/** Claude's process of `session` in the holder, exited or live. */
function held(session: string, exited: boolean): SessionEntry {
  return { session, label: 'l', pid: 900, cwd: temp.home, startedAt: 0, lastInputAt: null, lastOutputAt: null, exitedAt: exited ? 0 : null, exitCode: exited ? 0 : null, clients: 0, memoryBytes: null, owner: { session, workItemId: 1, key: null, nativeSessionId: null, role: 'agent' }, starting: false };
}

describe('Stop while a resume runs, through the page with the snapshot worker (architecture.md § Session lanes)', () => {
  it("offers Stop on the page's row as soon as a resume begins, accepts it before any worker build lands, and withdraws it once Stop ends the resume", async () => {
    writeSettings({ sessions: { installHooks: true }, sources: { adhoc: { repoRoot: temp.home } } });

    const spawn = deferred();
    const spawning = deferred();
    const runner: SessionRunner & { stops: string[] } = fakeRunner({
      leftovers: async () => [],
      newLaunchId: () => 'launch-2',
      resumeHeld: async (_session, _mode, _model, _label, launchId) => {
        spawning.resolve();
        await spawn.promise;
        return { launchId: launchId! };
      },
    });
    const entries = [held('s1', true)];
    const connection = {
      welcome: { protocol: 3, build: 'b', pid: 4243 },
      compatible: true,
      list: async () => entries,
      kill: async () => 0,
      onClose: () => {},
      close: () => {},
    } as unknown as HolderConnection;

    mkdirSync(join(temp.home, '.volant'), { recursive: true });
    writeFileSync(recordPath(join(temp.home, '.volant')), JSON.stringify({ protocol: 1, build: 'b', port: 4100, token: 'holder-token', pid: 4243, startedAt: '2026-11-18T00:00:00.000Z' }));

    // The worker builds the page's views from the composition root, as in production; this thread's Claude resumes through the fake runner.
    const { script, contributions } = await testRoot('builtInRoot.mjs');
    const app = await createServerApp({
      contributions: { ...contributions, providers: fakeProviders(runner) },
      sourcePlugins: BUILT_IN_PLUGINS,
      codeHosts: BUILT_IN_CODE_HOSTS,
      home: temp.home,
      log: () => {},
      deps: { exec: noCli, osHome: temp.home, newSessionId: () => 's1', holder: { connect: async () => connection, lockHeld: async () => true } },
      snapshotWorker: script,
    });

    closers.push(() => app.close());
    // A resume the test leaves hung would hold the server's close.
    closers.push(() => spawn.resolve());

    const store = Store.open(join(temp.home, '.volant', 'volant.db'));

    closers.push(() => store.close());
    app.services.flow.send({ type: 'adhoc', prompt: 'held', repoRoot: temp.home, start: true });
    await app.activity.settled();
    store.sessions.updateSession('s1', { providerRecord: heldRecord(true), launchId: 'launch-1', state: 'ended', endedAt: 0, released: true });

    const page = app.page!.opened();
    const { scopeGen } = (await routeOf(app, SELECT.path)({ pageKey: page, opId: 'select', workItemId: 1 })).body as { scopeGen: number };
    const offers = async () => ((await routeOf(app, PAGE_LIST.path)({ pageKey: page })).body as { groups: { rows: { workItemId: number | null; actions: { id: string }[] }[] }[] }).groups.flatMap((group) => group.rows).find((row) => row.workItemId === 1)!.actions.map((action) => action.id);

    await vi.waitFor(async () => expect(await offers()).not.toContain('stop'), withinTest());

    const resumed = routeOf(app, RESUME.path)({ pageKey: page, opId: 'resume', scopeGen, sessionId: 's1' });

    // The resume is spawning, before a worker build of it could land: the row the page lists offers Stop, and the page's Stop is accepted.
    await spawning.promise;
    expect(await offers()).toContain('stop');
    expect(await routeOf(app, ROW_ACTION.path)({ pageKey: page, scopeGen, opId: 'stop', workItemId: 1, id: 'stop' })).toEqual({ status: 200, body: { done: true } });
    expect(await resumed).toEqual({ status: 409, body: { error: 'Session s1-short was stopped while it resumed.' } });
    expect(await offers()).not.toContain('stop');
    await vi.waitFor(() => expect(runner.stops).toEqual(['s1']), withinTest());
    await vi.waitFor(() => expect(store.work.workItem(1)).toMatchObject({ status: 'blocked', error: 'Stopped by you.' }), withinTest());
    spawn.resolve();
    await vi.waitFor(() => expect(runner.stops).toEqual(['s1', 's1']), withinTest());
  });
});

/** The point of a resume's checks before its spawn that a test holds it at. */
type Phase = 'an end in progress' | 'the holder list' | 'the leftovers check';

describe('Stop while a resume checks the session before its spawn, through the page with the snapshot worker (architecture.md § Held Claude sessions, Resume serialization)', () => {
  it.each<Phase>(['an end in progress', 'the holder list', 'the leftovers check'])('offers and accepts Stop while the resume waits on %s, ends the resume and spawns nothing', async (phase) => {
    writeSettings({ sessions: { installHooks: true }, sources: { adhoc: { repoRoot: temp.home } } });

    const tree = [{ pid: 77, created: '2026-12-06T00:00:00.000Z' }];
    const hold = deferred();
    const held_ = deferred();
    let holding: Phase | null = null;
    // The leftovers of the last run block a first resume, which makes the row offer their Stop, the end the resume then waits on.
    let left = phase === 'an end in progress' ? tree : [];
    const runner: SessionRunner & { stops: string[] } = fakeRunner({
      leftovers: async () => {
        if (holding === 'the leftovers check') {
          held_.resolve();
          await hold.promise;
        }

        return left;
      },
      newLaunchId: () => 'launch-2',
      resumeHeld: vi.fn(async (_session, _mode, _model, _label, launchId) => ({ launchId: launchId! })),
    });
    const stop = runner.stop;

    runner.stop = async (target, reason) => {
      if (target.lastTree !== undefined) {
        held_.resolve();
        await hold.promise;
        left = [];
      }

      return stop(target, reason);
    };

    const entries = [held('s1', true)];
    const connection = {
      welcome: { protocol: 3, build: 'b', pid: 4243 },
      compatible: true,
      list: async () => {
        if (holding === 'the holder list') {
          held_.resolve();
          await hold.promise;
        }

        return entries;
      },
      kill: async () => 0,
      onClose: () => {},
      close: () => {},
    } as unknown as HolderConnection;

    mkdirSync(join(temp.home, '.volant'), { recursive: true });
    writeFileSync(recordPath(join(temp.home, '.volant')), JSON.stringify({ protocol: 1, build: 'b', port: 4100, token: 'holder-token', pid: 4243, startedAt: '2026-11-18T00:00:00.000Z' }));

    const { script, contributions } = await testRoot('builtInRoot.mjs');
    const app = await createServerApp({
      contributions: { ...contributions, providers: fakeProviders(runner) },
      sourcePlugins: BUILT_IN_PLUGINS,
      codeHosts: BUILT_IN_CODE_HOSTS,
      home: temp.home,
      log: () => {},
      deps: { exec: noCli, osHome: temp.home, newSessionId: () => 's1', holder: { connect: async () => connection, lockHeld: async () => true } },
      snapshotWorker: script,
    });

    closers.push(() => app.close());
    closers.push(() => hold.resolve());

    const store = Store.open(join(temp.home, '.volant', 'volant.db'));

    closers.push(() => store.close());
    app.services.flow.send({ type: 'adhoc', prompt: 'held', repoRoot: temp.home, start: true });
    await app.activity.settled();
    store.sessions.updateSession('s1', { providerRecord: heldRecord(true), launchId: 'launch-1', state: 'ended', endedAt: 0, released: true, lastTree: tree });

    const page = app.page!.opened();
    const { scopeGen } = (await routeOf(app, SELECT.path)({ pageKey: page, opId: 'select', workItemId: 1 })).body as { scopeGen: number };
    const offers = async () => ((await routeOf(app, PAGE_LIST.path)({ pageKey: page })).body as { groups: { rows: { workItemId: number | null; actions: { id: string }[] }[] }[] }).groups.flatMap((group) => group.rows).find((row) => row.workItemId === 1)!.actions.map((action) => action.id);
    let ops = 0;
    const resume = () => routeOf(app, RESUME.path)({ pageKey: page, opId: `resume-${++ops}`, scopeGen, sessionId: 's1' });
    const pressStop = () => routeOf(app, ROW_ACTION.path)({ pageKey: page, scopeGen, opId: `stop-${++ops}`, workItemId: 1, id: 'stop' });

    await vi.waitFor(async () => expect(await offers()).not.toContain('stop'), withinTest());

    if (phase === 'an end in progress') {
      expect(await resume()).toEqual({ status: 409, body: { error: 'Session s1-short still has 1 process from its previous run (pid 77). Stop them or wait for them to end.' } });
      await vi.waitFor(async () => expect(await offers()).toContain('stop'), withinTest());
      expect(await pressStop()).toEqual({ status: 200, body: { done: true } });
    } else {
      holding = phase;
    }

    const resumed = resume();

    await held_.promise;
    // Held before its spawn, the resume runs: the page's row offers Stop, and the page's Stop is accepted and ends the resume.
    expect(await offers()).toContain('stop');
    expect(await pressStop()).toEqual({ status: 200, body: { done: true } });
    hold.resolve();
    expect(await resumed).toEqual({ status: 409, body: { error: 'Session s1-short was stopped while it resumed.' } });
    await vi.waitFor(() => expect(store.work.workItem(1)).toMatchObject({ status: 'blocked', error: 'Stopped by you.' }), withinTest());
    await app.activity.settled();
    expect(runner.resumeHeld).not.toHaveBeenCalled();
    expect(store.sessions.session('s1')).toMatchObject({ state: 'ended', launchId: 'launch-1' });
    await vi.waitFor(async () => expect(await offers()).not.toContain('stop'), withinTest());
  });
});
