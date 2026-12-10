import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Store } from '../db/store.js';
import { SELECT } from '@volant/shared/routes/selectionRoutes';
import { SEND } from '@volant/shared/routes/conversationRoutes';
import { HolderError, recordPath } from '@volant/holder';
import type { SessionEntry } from '@volant/holder';
import { describe, expect, it, vi } from 'vitest';
import { withinTest } from '../../../../tools/vitest-wait.js';
import { createServerApp } from '../root.js';
import type { HolderConnection } from '../sessions/holder.js';
import { useTempDir, RULE } from '../conversation/test/conversationFixtures.js';
import { useAppHome, closers, fakeProviders, noCli, routeOf, runningSession, temp, writeSettings } from './appFixtures.js';
import { testRoot } from './roots.js';
import { useServicesHome } from './servicesFixtures.js';
import { BUILT_IN_CODE_HOSTS, BUILT_IN_PLUGINS } from './sourcePlugins.js';

useTempDir();
useAppHome();
useServicesHome();

/** A frame of the page's conversation stream: its event and data. */
interface Frame {
  event: string;
  data: Record<string, unknown>;
}

function parse(frame: string): Frame {
  const event = /^event: (.*)$/m.exec(frame)?.[1] ?? '';
  const data = /^data: (.*)$/m.exec(frame)?.[1];

  return { event, data: data === undefined ? {} : (JSON.parse(data) as Record<string, unknown>) };
}

describe('a message sent after the held process exited, through the page with the snapshot worker', () => {
  it('ends the session before the draft comes back, so a resend resumes the session rather than typing into the exited process', async () => {
    writeSettings({ sessions: { installHooks: true }, repos: [{ name: 'home', folder: temp.home }] });

    // Claude's process in the holder, live until `/exit` is typed in the page's Console; then the holder lists it exited and refuses input to it.
    let exitedAt: number | null = null;
    const entry = (): SessionEntry => ({ session: 's1', label: 'l', pid: 900, cwd: temp.home, startedAt: 0, lastInputAt: null, lastOutputAt: null, exitedAt, exitCode: exitedAt === null ? null : 0, clients: 1, memoryBytes: null, owner: { session: 's1', workItemId: 1, key: null, nativeSessionId: 's1-native', role: 'agent' }, starting: false });
    const writes: string[] = [];
    let spawns = 0;
    const connection = {
      welcome: { protocol: 3, build: 'b', pid: 4243 },
      compatible: true,
      list: async () => [entry()],
      kill: async () => 0,
      // The screen the exited Claude left: its empty input box, still drawn.
      snapshot: async () => ({ data: ['', RULE, '❯ ', RULE].join('\r\n'), cols: 40, rows: 5, rev: 1, keyAt: null }),
      screen: async () => ({ head: '', text: '' }),
      // The resume a resend starts: the holder refuses to spawn it, so nothing runs.
      spawn: async () => {
        spawns++;
        throw new HolderError('The terminal holder refused the spawn.', true);
      },
      write: async (_session: string, data: string) => {
        writes.push(data);

        if (exitedAt !== null) {
          throw new HolderError('Session s1 has ended.', true);
        }

        return { rev: 2 };
      },
      onClose: () => {},
      close: () => {},
    } as unknown as HolderConnection;

    mkdirSync(join(temp.home, '.volant'), { recursive: true });
    writeFileSync(recordPath(join(temp.home, '.volant')), JSON.stringify({ protocol: 3, build: 'b', port: 4100, token: 'holder-token', pid: 4243, startedAt: '2026-11-18T00:00:00.000Z' }));

    // Claude's own Code Mode runner, so the roster reads the holder's list as in production.
    const { script, contributions } = await testRoot('builtInRoot.mjs');
    const app = await createServerApp({
      contributions: { ...contributions, providers: fakeProviders() },
      sourcePlugins: BUILT_IN_PLUGINS,
      codeHosts: BUILT_IN_CODE_HOSTS,
      home: temp.home,
      log: () => {},
      deps: { exec: noCli, osHome: temp.home, holder: { connect: async () => connection, lockHeld: async () => true } },
      snapshotWorker: script,
    });

    closers.push(() => app.close());

    const store = Store.open(join(temp.home, '.volant', 'volant.db'));

    closers.push(() => store.close());

    const sessionId = runningSession(app, temp.home, 's1');

    store.sessions.updateSession(sessionId, { state: 'idle' });
    await app.services.roster.read();

    const page = app.page!.opened();
    const frames: Frame[] = [];

    app.conversation!(page, (frame) => frames.push(parse(frame)));

    const { scopeGen } = (await routeOf(app, SELECT.path)({ pageKey: page, opId: 'select', workItemId: 1 })).body as { scopeGen: number };
    const sessionFrames = () => frames.filter((frame) => frame.event === 'session').map((frame) => frame.data['session'] as { id: string; state: string; conversation: string; reason: string | null });

    await vi.waitFor(() => expect(sessionFrames().at(-1)).toMatchObject({ id: 's1', state: 'idle', conversation: 'full' }), withinTest());

    // `/exit` typed in the Console: the process exits, and nothing resumes it. The page's send comes about 150 ms later.
    exitedAt = Date.now();
    await new Promise((resolve) => setTimeout(resolve, 150));

    const send = await routeOf(app, SEND.path)({ pageKey: page, opId: 'send-1', scopeGen, sessionId: 's1', launch: 'launch-1', text: 'Reply with the word OK and nothing else.' });

    expect(send.status).toBe(200);

    const id = (send.body as { message: { id: string } }).message.id;
    const giveBack = () => frames.findIndex((frame) => frame.event === 'message' && (frame.data['message'] as { id?: string } | undefined)?.id === id && (frame.data['message'] as { delivery?: string }).delivery === 'not-sent');

    // The roster timer reads every 30 s; the end comes from the refused write, within moments.
    await vi.waitFor(() => expect(giveBack()).not.toBe(-1), { timeout: 5_000 });
    expect(store.sessions.session('s1')).toMatchObject({ state: 'ended' });

    // When the draft comes back, the page already shows the session ended, its composer taking a message that resumes it.
    const before = frames.slice(0, giveBack()).filter((frame) => frame.event === 'session').at(-1)?.data['session'];

    expect(before).toMatchObject({ id: 's1', state: 'ended', conversation: 'full', reason: null });
    expect(frames[giveBack()]!.data['message']).toMatchObject({ error: 'Session s1 has ended.' });

    // A resend resumes the session first; the holder refuses the spawn, so the draft comes back with why, and nothing more is typed.
    const typed = writes.length;
    const resend = await routeOf(app, SEND.path)({ pageKey: page, opId: 'send-2', scopeGen, sessionId: 's1', launch: 'launch-1', text: 'Reply with the word OK and nothing else.' });

    expect(resend.status).toBe(200);

    const resent = (resend.body as { message: { id: string } }).message.id;

    await vi.waitFor(() => expect(frames.find((frame) => frame.event === 'message' && (frame.data['message'] as { id?: string; delivery?: string }).id === resent && (frame.data['message'] as { delivery?: string }).delivery === 'not-sent')?.data['message']).toMatchObject({ error: 'The terminal holder refused the spawn.' }), { timeout: 5_000 });
    expect(spawns).toBe(1);
    expect(writes).toHaveLength(typed);
  });
});
