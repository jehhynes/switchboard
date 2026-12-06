import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { heldRecord } from '@switchboard/claude';
import { Store } from '@switchboard/core';
import type { SessionRunner } from '@switchboard/core';
import { ROW_ACTION } from '@switchboard/core/rowRoutes';
import { PAGE_LIST } from '@switchboard/protocol/listHeaderRoutes';
import { SELECT } from '@switchboard/core/selectionRoutes';
import { RESUME } from '@switchboard/core/sessionInputRoutes';
import { recordPath } from '@switchboard/holder';
import type { SessionEntry } from '@switchboard/holder';
import { describe, expect, it, vi } from 'vitest';
import { createServerApp } from '../root.js';
import type { HolderConnection } from '../sessions/holder.js';
import { closers, fakeProviders, noCli, routeOf, temp, writeSettings } from './appFixtures.js';
import { testRoot } from './roots.js';
import { deferred, fakeRunner } from './servicesFixtures.js';
import { BUILT_IN_CODE_HOSTS, BUILT_IN_PLUGINS } from './sourcePlugins.js';

/** Claude's process of `session` in the holder, exited or live. */
function held(session: string, exited: boolean): SessionEntry {
  return { session, label: 'l', pid: 900, cwd: 'D:/scratch', startedAt: 0, lastInputAt: null, lastOutputAt: null, exitedAt: exited ? 0 : null, exitCode: exited ? 0 : null, clients: 0, memoryBytes: null, owner: { session, workItemId: 1, key: null, nativeSessionId: null, role: 'agent' }, starting: false };
}

describe('Stop while a resume runs, through the page with the snapshot worker (target-architecture.md § 8.3)', () => {
  it("offers Stop on the page's row as soon as a resume begins, accepts it before any worker build lands, and withdraws it once Stop ends the resume", async () => {
    writeSettings({ sessions: { installHooks: true }, sources: { adhoc: { repoRoot: 'D:/scratch' } } });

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

    mkdirSync(join(temp.home, '.switchboard'), { recursive: true });
    writeFileSync(recordPath(join(temp.home, '.switchboard')), JSON.stringify({ protocol: 1, build: 'b', port: 4100, token: 'holder-token', pid: 4243, startedAt: '2026-11-18T00:00:00.000Z' }));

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

    const store = Store.open(join(temp.home, '.switchboard', 'switchboard.db'));

    closers.push(() => store.close());
    app.services.flow.send({ type: 'adhoc', prompt: 'held', repoRoot: 'D:/scratch', start: true });
    await app.activity.settled();
    store.sessions.updateSession('s1', { providerRecord: heldRecord(true), launchId: 'launch-1', state: 'ended', endedAt: 0, released: true });

    const page = app.page!.opened();
    const { scopeGen } = (await routeOf(app, SELECT.path)({ pageKey: page, opId: 'select', workItemId: 1 })).body as { scopeGen: number };
    const offers = async () => ((await routeOf(app, PAGE_LIST.path)({ pageKey: page })).body as { groups: { rows: { workItemId: number | null; actions: { id: string }[] }[] }[] }).groups.flatMap((group) => group.rows).find((row) => row.workItemId === 1)!.actions.map((action) => action.id);

    await vi.waitFor(async () => expect(await offers()).not.toContain('stop'));

    const resumed = routeOf(app, RESUME.path)({ pageKey: page, opId: 'resume', scopeGen, sessionId: 's1' });

    // The resume is spawning, before a worker build of it could land: the row the page lists offers Stop, and the page's Stop is accepted.
    await spawning.promise;
    expect(await offers()).toContain('stop');
    expect(await routeOf(app, ROW_ACTION.path)({ pageKey: page, scopeGen, opId: 'stop', workItemId: 1, id: 'stop' })).toEqual({ status: 200, body: { done: true } });
    expect(await resumed).toEqual({ status: 409, body: { error: 'Session s1-short was stopped while it resumed.' } });
    expect(await offers()).not.toContain('stop');
    await vi.waitFor(() => expect(runner.stops).toEqual(['s1']));
    await vi.waitFor(() => expect(store.work.workItem(1)).toMatchObject({ status: 'blocked', error: 'Stopped by you.' }));
    spawn.resolve();
    await vi.waitFor(() => expect(runner.stops).toEqual(['s1', 's1']));
  });
});
