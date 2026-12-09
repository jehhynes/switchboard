import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { heldRecord } from '@volant/claude';
import { Store } from '../db/store.js';
import { HOLDER_RESTART } from '@volant/shared/routes/heldRoutes';
import { recordPath } from '@volant/holder';
import type { SessionEntry } from '@volant/holder';
import { describe, expect, it, vi } from 'vitest';
import { withinTest } from '../../../../tools/vitest-wait.js';
import { createServerApp } from '../root.js';
import type { HolderConnection } from '../sessions/holder.js';
import { PAGE_FOCUS } from '@volant/shared/routes/selectionRoutes';
import { useAppHome, closers, fakeProviders, noCli, routeOf, temp, writeSettings } from './appFixtures.js';
import { LINK_KINDS } from './linkKinds.js';
import { WORK_ACTIONS } from './workActions.js';
import { testRoot } from './roots.js';
import { useServicesHome, fakeRunner } from './servicesFixtures.js';
import { BUILT_IN_CODE_HOSTS, BUILT_IN_PLUGINS } from './sourcePlugins.js';

useAppHome();
useServicesHome();

const CHANGED = 'The held sessions changed since you were asked. Press Restart and resume again to see them.';

describe('Restart and resume, through the page with the snapshot worker (architecture.md § Restarting the holder)', () => {
  it('refuses a confirmation that leaves out a turn started after the last worker build, and accepts the one that names it', async () => {
    writeSettings({ sessions: { installHooks: false }, sources: { adhoc: { repoRoot: temp.home } } });

    const runner = fakeRunner({ observe: async (sessions) => ({ sessions: sessions.map((session) => ({ sessionId: session.id, state: 'idle' as const, detail: null })) }) });
    const entries: SessionEntry[] = [
      { session: 's1', label: 'l', pid: 900, cwd: temp.home, startedAt: 0, lastInputAt: null, lastOutputAt: null, exitedAt: null, exitCode: null, clients: 0, memoryBytes: null, owner: { session: 's1', workItemId: 1, key: null, nativeSessionId: null, role: 'agent' }, starting: false },
    ];
    // A holder of an older protocol, so the bell asks to restart it.
    const connection = { welcome: { protocol: 1, build: 'b', pid: 4243 }, compatible: false, list: async () => entries, kill: async () => 0, onClose: () => {}, close: () => {} } as unknown as HolderConnection;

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
    // The accepted restart runs in the background; it replaces this holder with itself.
    app.services.holder.restart = async () => ({ holder: connection });

    const store = Store.open(join(temp.home, '.volant', 'volant.db'));

    closers.push(() => store.close());
    app.services.flow.send({ type: 'adhoc', prompt: 'Held work', repoRoot: temp.home, start: true });
    await app.activity.settled();
    store.sessions.updateSession('s1', { providerRecord: heldRecord(true), launchId: 'launch-1' });
    app.services.flow.send({ type: 'state-observed', sessionId: 's1', state: 'idle', detail: null });
    await app.services.roster.read();

    // The confirmation the page shows, from the header the worker's builds send it.
    const page = app.page!.opened();
    const frames: string[] = [];

    app.conversation!(page, (frame) => frames.push(frame));

    const asked = () =>
      frames
        .flatMap((frame) => (frame.includes('"header"') ? [JSON.parse(frame.slice(frame.indexOf('data: ') + 6)) as { header?: { notices: Array<{ action?: { kind: string; confirm?: { detail: string } } }> } }] : []))
        .flatMap((one) => one.header?.notices ?? [])
        .flatMap((notice) => (notice.action?.kind === 'holder-restart' ? [notice.action.confirm!.detail] : []))
        .at(-1);

    // While the session is idle, the confirmation names no turn it interrupts.
    await vi.waitFor(() => expect(asked()).toEqual(expect.any(String)), withinTest());
    expect(asked()).not.toContain('Held work');

    const idle = asked()!;

    // The session starts a turn; the worker's build of it has not landed when the operator confirms what the page showed.
    app.services.flow.send({ type: 'state-observed', sessionId: 's1', state: 'running', detail: null });
    expect(await routeOf(app, HOLDER_RESTART.path)({ pageKey: page, detail: idle })).toEqual({ status: 409, body: { error: CHANGED } });

    // The page is sent the confirmation that names the turn, which the restart then accepts.
    await vi.waitFor(() => expect(asked()).toContain('Held work'), withinTest());
    expect(await routeOf(app, HOLDER_RESTART.path)({ pageKey: page, detail: asked() })).toEqual({ status: 200, body: { started: true } });
  });
});

describe('Restart and resume, through the page (architecture.md § Restarting the holder)', () => {
  it("sends the page a build's one-time notice before its needs-you alert", async () => {
    writeSettings({ sessions: { installHooks: false }, sources: { adhoc: { repoRoot: temp.home } } });

    // A holder of an older protocol, which the restart replaces once the test lets it.
    const connection = { welcome: { protocol: 1, build: 'b', pid: 4243 }, compatible: false, list: async () => [], kill: async () => 0, onClose: () => {}, close: () => {} } as unknown as HolderConnection;
    let restarted = (): void => {};

    mkdirSync(join(temp.home, '.volant'), { recursive: true });
    writeFileSync(recordPath(join(temp.home, '.volant')), JSON.stringify({ protocol: 1, build: 'b', port: 4100, token: 'holder-token', pid: 4243, startedAt: '2026-11-18T00:00:00.000Z' }));

    const app = await createServerApp({
      contributions: { providers: fakeProviders(), linkKinds: LINK_KINDS, workActions: WORK_ACTIONS },
      sourcePlugins: BUILT_IN_PLUGINS,
      codeHosts: BUILT_IN_CODE_HOSTS,
      home: temp.home,
      log: () => {},
      deps: { exec: noCli, osHome: temp.home, holder: { connect: async () => connection, lockHeld: async () => true } },
    });

    closers.push(() => app.close());
    app.services.holder.restart = () => new Promise((done) => (restarted = () => done({ holder: connection })));

    // The installed page that may notify, which raises needs-you alerts.
    const page = app.page!.opened(true, false, 'sign-in-a');
    const frames: string[] = [];

    app.conversation!(page, (frame) => frames.push(frame));
    expect(await routeOf(app, PAGE_FOCUS.path)({ pageKey: page, focused: true, notify: true })).toEqual({ status: 200, body: { focused: true } });

    // A work item built once, and the holder restarting.
    app.services.flow.send({ type: 'adhoc', prompt: 'Fix the badge', repoRoot: temp.home, start: false });
    await app.services.held.list();
    expect(app.services.held.restart()).toBeNull();
    await vi.waitFor(() => expect(app.services.snapshotInputs().holder?.restart?.state).toBe('running'), withinTest());
    await new Promise((done) => setImmediate(done));

    // The work item turns to the operator, and the restart ends, with nothing built between, so one build carries both.
    const writer = Store.open(join(temp.home, '.volant', 'volant.db'));

    writer.work.updateWorkItem(1, { status: 'awaiting-approval' });
    writer.close();
    restarted();

    const events = () => frames.flatMap((frame) => (/^event: (notice|needs)$/m.exec(frame)?.slice(1, 2) ?? []));

    await vi.waitFor(() => expect(events()).toHaveLength(2), withinTest());
    expect(events()).toEqual(['notice', 'needs']);
  });
});
