import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { heldRecord } from '@switchboard/claude';
import { Store } from '@switchboard/core/db/store';
import { SUPERSEDED } from '@switchboard/domain/providers/sessionWrites';
import type { SessionRunner } from '@switchboard/domain/contract/provider';
import { ROW_ACTION } from '@switchboard/shared/routes/workItemActionRoutes';
import { SELECT } from '@switchboard/shared/routes/selectionRoutes';
import { SEND } from '@switchboard/shared/routes/conversationRoutes';
import { recordPath } from '@switchboard/holder';
import type { SessionEntry } from '@switchboard/holder';
import { describe, expect, it, vi } from 'vitest';
import { createServerApp } from '../root.js';
import type { HolderConnection } from '../sessions/holder.js';
import { useTempDir, RULE } from '../conversation/test/conversationFixtures.js';
import { useAppHome, closers, fakeProviders, noCli, routeOf, temp, writeSettings } from './appFixtures.js';
import { testRoot } from './roots.js';
import { useServicesHome, deferred, fakeRunner } from './servicesFixtures.js';
import { BUILT_IN_CODE_HOSTS, BUILT_IN_PLUGINS } from './sourcePlugins.js';

useTempDir();
useAppHome();
useServicesHome();

/** Claude's live process of `session` in the holder. */
function held(session: string): SessionEntry {
  return { session, label: 'l', pid: 900, cwd: temp.home, startedAt: 0, lastInputAt: null, lastOutputAt: null, exitedAt: null, exitCode: null, clients: 0, memoryBytes: null, owner: { session, workItemId: 1, key: null, nativeSessionId: 's1-native', role: 'agent' }, starting: false };
}

describe('Stop while a message is being sent, through the page with the snapshot worker (target-architecture.md § 8.3)', () => {
  it('ends the session at once while the holder has not answered the paste, and writes nothing more of the message', async () => {
    writeSettings({ sessions: { installHooks: true }, sources: { adhoc: { repoRoot: temp.home } } });

    const launches: Array<string | null | undefined> = [];
    const runner: SessionRunner & { stops: string[] } = fakeRunner();
    const stop = runner.stop;

    // The launch the stop runs under goes with it, so its end never reaches a later launch.
    runner.stop = (target, reason) => (launches.push(target.launchId), stop(target, reason));
    const pasting = deferred();
    let answer = (): void => {};
    const pasted = new Promise<{ rev: number }>((done) => (answer = () => done({ rev: 2 })));
    const writes: string[] = [];
    const connection = {
      welcome: { protocol: 3, build: 'b', pid: 4243 },
      compatible: true,
      list: async () => [held('s1')],
      kill: async () => 0,
      // An empty input box, so the message is typed at once.
      snapshot: async () => ({ data: ['', RULE, '❯ \u001b[2mTry "fix it"\u001b[22m', RULE].join('\r\n'), cols: 40, rows: 5, rev: 1, keyAt: null }),
      // The holder takes the paste and never answers it.
      write: async (_session: string, data: string) => {
        writes.push(data);
        pasting.resolve();
        return pasted;
      },
      onClose: () => {},
      close: () => {},
    } as unknown as HolderConnection;

    mkdirSync(join(temp.home, '.switchboard'), { recursive: true });
    writeFileSync(recordPath(join(temp.home, '.switchboard')), JSON.stringify({ protocol: 3, build: 'b', port: 4100, token: 'holder-token', pid: 4243, startedAt: '2026-11-18T00:00:00.000Z' }));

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
    // A paste the test leaves unanswered would hold the server's close.
    closers.push(() => answer());

    const store = Store.open(join(temp.home, '.switchboard', 'switchboard.db'));

    closers.push(() => store.close());
    app.services.flow.send({ type: 'adhoc', prompt: 'held', repoRoot: temp.home, start: true });
    await app.activity.settled();
    store.sessions.updateSession('s1', { providerRecord: heldRecord(true), launchId: 'launch-1', state: 'idle', nativeSessionId: 's1-native' });

    const page = app.page!.opened();
    const { scopeGen } = (await routeOf(app, SELECT.path)({ pageKey: page, opId: 'select', workItemId: 1 })).body as { scopeGen: number };
    const sent = await routeOf(app, SEND.path)({ pageKey: page, opId: 'send', scopeGen, sessionId: 's1', launch: 'launch-1', text: 'Hello' });
    const message = (sent.body as { message: { id: string } }).message;

    expect(sent.status).toBe(200);
    await pasting.promise;

    // The paste holds the session's lane, and Stop takes it from the paste: the page's Stop ends the session without waiting for the holder.
    expect(await routeOf(app, ROW_ACTION.path)({ pageKey: page, scopeGen, opId: 'stop', workItemId: 1, id: 'stop' })).toEqual({ status: 200, body: { done: true } });
    await vi.waitFor(() => expect(runner.stops).toEqual(['s1']));
    expect(launches).toEqual(['launch-1']);
    await vi.waitFor(() => expect(store.work.workItem(1)).toMatchObject({ status: 'blocked', error: 'Stopped by you.' }));

    // The holder answers the paste late, and no Enter follows it.
    answer();
    await vi.waitFor(() => expect(store.conversations.message(message.id)?.delivery).not.toBe('open'), { timeout: 15_000 });
    // No Enter submitted the paste and the transcript lacks it, so the message is not sent: it leaves the conversation, and the page that sent
    // it gets its draft back with why.
    expect(store.conversations.message(message.id)).toBeNull();
    expect(await routeOf(app, SEND.path)({ pageKey: page, opId: 'send', scopeGen, sessionId: 's1', launch: 'launch-1', text: 'Hello' })).toEqual({ status: 409, body: { error: SUPERSEDED } });
    expect(writes).toEqual(['\u001b[200~Hello\u001b[201~']);
  });
});
