import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { heldRecord } from '@switchboard/claude';
import { Store } from '@switchboard/core';
import { HOLDER_RESTART } from '@switchboard/core/heldRoutes';
import { recordPath } from '@switchboard/holder';
import type { SessionEntry } from '@switchboard/holder';
import { describe, expect, it, vi } from 'vitest';
import { createServerApp } from '../app.js';
import type { HolderConnection } from '../sessions/holder.js';
import { closers, fakeProviders, noCli, routeOf, temp, writeSettings } from './appFixtures.js';
import { testRoot } from './roots.js';
import { fakeRunner } from './runtimeFixtures.js';
import { BUILT_IN_CODE_HOSTS, BUILT_IN_PLUGINS } from './sourcePlugins.js';

const CHANGED = 'The held sessions changed since you were asked. Press Restart and resume again to see them.';

describe('Restart and resume, through the page with the snapshot worker (architecture.md § Restarting the holder)', () => {
  it('refuses a confirmation that leaves out a turn started after the last worker build, and accepts the one that names it', async () => {
    writeSettings({ sessions: { installHooks: false }, sources: { adhoc: { repoRoot: 'D:/scratch' } } });

    const runner = fakeRunner({ observe: async (sessions) => ({ sessions: sessions.map((session) => ({ sessionId: session.id, state: 'idle' as const, detail: null })) }) });
    const entries: SessionEntry[] = [
      { session: 's1', label: 'l', pid: 900, cwd: 'D:/scratch', startedAt: 0, lastInputAt: null, lastOutputAt: null, exitedAt: null, exitCode: null, clients: 0, memoryBytes: null, owner: { session: 's1', workItemId: 1, key: null, nativeSessionId: null, role: 'agent' }, starting: false },
    ];
    // A holder of an older protocol, so the bell asks to restart it.
    const connection = { welcome: { protocol: 1, build: 'b', pid: 4243 }, compatible: false, list: async () => entries, kill: async () => 0, onClose: () => {}, close: () => {} } as unknown as HolderConnection;

    mkdirSync(join(temp.home, '.switchboard'), { recursive: true });
    writeFileSync(recordPath(join(temp.home, '.switchboard')), JSON.stringify({ protocol: 1, build: 'b', port: 4100, token: 'holder-token', pid: 4243, startedAt: '2026-11-18T00:00:00.000Z' }));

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
    app.runtime['holder'].restart = async () => ({ holder: connection });

    const store = Store.open(join(temp.home, '.switchboard', 'switchboard.db'));

    closers.push(() => store.close());
    app.runtime.flow.send({ type: 'adhoc', prompt: 'Held work', repoRoot: 'D:/scratch', start: true });
    await app.activity.settled();
    store.sessions.updateSession('s1', { providerRecord: heldRecord(true), launchId: 'launch-1' });
    app.runtime.flow.send({ type: 'state-observed', sessionId: 's1', state: 'idle', detail: null });
    await app.runtime.roster.read();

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
    await vi.waitFor(() => expect(asked()).toEqual(expect.any(String)));
    expect(asked()).not.toContain('Held work');

    const idle = asked()!;

    // The session starts a turn; the worker's build of it has not landed when the operator confirms what the page showed.
    app.runtime.flow.send({ type: 'state-observed', sessionId: 's1', state: 'running', detail: null });
    expect(await routeOf(app, HOLDER_RESTART.path)({ pageKey: page, detail: idle })).toEqual({ status: 409, body: { error: CHANGED } });

    // The page is sent the confirmation that names the turn, which the restart then accepts.
    await vi.waitFor(() => expect(asked()).toContain('Held work'));
    expect(await routeOf(app, HOLDER_RESTART.path)({ pageKey: page, detail: asked() })).toEqual({ status: 200, body: { started: true } });
  });
});
