import { BUILT_IN_PROVIDERS } from './providers.js';
import { BUILT_IN_CODE_HOSTS, BUILT_IN_PLUGINS } from './sourcePlugins.js';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Exec } from '@switchboard/claude';
import { Store } from '@switchboard/core';
import type { SessionRunner } from '@switchboard/core';
import { createServer as createNetServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServerApp } from '../app.js';
import { windowOf, windowsDir } from '../access/workspaces.js';
import { loadConfig } from '../settings/config.js';
import { postToServer } from '../lifecycle/client.js';
import { listenHttp } from '../routes/http.js';
import type { Snapshot } from '../read-model/snapshot.js';
import { gitBashRoot, claimBody, reportBody, ticketBody } from '../sessions/report.js';
import { tempHome, until } from './helpers.js';
import type { ServerApp } from '../lifecycle/serve.js';
import type { RuntimeDeps } from '../runtime.js';
import { routeOf, temp, closers, noCli, writeSettings, start, needingIn } from './appFixtures.js';
import { NEW_SESSION } from '@switchboard/core/newSessionRoutes';
import { PAGE_FOCUS, SELECT } from '@switchboard/core/selectionRoutes';
import { NOTICE_DISMISS, PAGE_LIST } from '@switchboard/protocol/listHeaderRoutes';
import { HELD_LIST, HELD_OPEN, HELD_STOP, HOLDER_RESTART } from '@switchboard/core/heldRoutes';
import { LINK_KINDS } from './linkKinds.js';
import { WORK_ACTIONS } from './workActions.js';
import { heldRecord } from '@switchboard/claude';

/** The needs-you alerts the server shows as system notifications; no test shows a real one. */
const systemAlerts = vi.hoisted(() => [] as Array<{ alerts: unknown[]; sound: boolean }>);

vi.mock('../alerts/systemAlerts.js', () => ({ systemNotifier: () => ({ notify: (alerts: unknown[], sound: boolean) => systemAlerts.push({ alerts: [...alerts], sound }) }) }));

beforeEach(() => {
  systemAlerts.length = 0;
});

describe('createServerApp', () => {
  it('shows each needs-you message on one surface: the installed page used last, else a system notification, sounding there (PRD R65)', async () => {
    writeSettings({ sessions: { installHooks: false }, sources: { adhoc: { repoRoot: 'D:/scratch' } } });
    const app = await start();
    const frames: string[] = [];
    const needing = needingIn(app);
    const pageNeeds = () => frames.filter((frame) => frame.includes('event: needs\n')).map((frame) => JSON.parse(frame.slice(frame.indexOf('data: ') + 6)) as Record<string, unknown>);

    // A browser tab is not the installed app, so with alerts.surface auto a system notification says it, opening the page at the work item.
    app.conversation!(app.page!.opened(false), (frame) => frames.push(frame));

    const first = await needing('Fix the badge');

    await until(() => (systemAlerts.length === 1 ? true : null));
    expect(systemAlerts).toEqual([{ alerts: [{ workItemId: first, title: 'Fix the badge', reason: 'Review, then approve', url: `http://127.0.0.1:47616/page/#w=${first}` }], sound: true }]);
    expect(pageNeeds()).toEqual([]);

    // The installed app that may not show notifications cannot alert either.
    const installed = app.page!.opened(true);

    app.conversation!(installed, (frame) => frames.push(frame));
    await needing('Add a test');
    await until(() => (systemAlerts.length === 2 ? true : null));
    expect(pageNeeds()).toEqual([]);

    // Once it may, it says it instead, with the sound.
    expect(await routeOf(app, PAGE_FOCUS.path)({ pageKey: installed, focused: false, notify: true })).toEqual({ status: 200, body: { focused: false } });
    expect(await routeOf(app, PAGE_FOCUS.path)({ pageKey: installed, focused: false, notify: 'yes' })).toEqual({ status: 400, body: { error: 'Expected {pageKey, focused, notify?}.', code: 'invalid-input' } });

    const second = await needing('Rename the field');

    expect(pageNeeds()).toEqual([expect.objectContaining({ type: 'needs', items: [{ workItemId: second, message: 'Switchboard: Rename the field — Review, then approve' }], sound: true })]);
    expect(systemAlerts).toHaveLength(2);
  });

  it('shows needs-you messages for the retired alerts.surface dock as for auto, and as system notifications for system even with a page that may notify (PRD R65)', async () => {
    writeSettings({ sessions: { installHooks: false }, sources: { adhoc: { repoRoot: 'D:/scratch' } }, alerts: { surface: 'dock' } });
    const listApp = await start();
    const listFrames: string[] = [];

    // With no installed page that may notify, a system notification says it.
    const first = await needingIn(listApp)('Fix the badge');

    await until(() => (systemAlerts.length === 1 ? true : null));
    expect(systemAlerts[0]).toEqual({ alerts: [expect.objectContaining({ workItemId: first, title: 'Fix the badge' })], sound: true });

    // The installed page that may notify says it instead.
    const listPage = listApp.page!.opened(true);

    listApp.conversation!(listPage, (frame) => listFrames.push(frame));
    expect(await routeOf(listApp, PAGE_FOCUS.path)({ pageKey: listPage, focused: false, notify: true })).toEqual({ status: 200, body: { focused: false } });

    const shown = await needingIn(listApp)('Rename the field');

    await until(() => (listFrames.some((frame) => frame.includes('event: needs\n')) ? true : null));
    expect(listFrames.find((frame) => frame.includes('event: needs\n'))).toContain(`"workItemId":${shown}`);
    expect(systemAlerts).toHaveLength(1);
    systemAlerts.length = 0;
    closers.pop();
    await listApp.close();

    writeSettings({ sessions: { installHooks: false }, sources: { adhoc: { repoRoot: 'D:/scratch' } }, alerts: { surface: 'system' } });
    const app = await start();
    const frames: string[] = [];
    const installed = app.page!.opened(true);

    app.conversation!(installed, (frame) => frames.push(frame));
    expect(await routeOf(app, PAGE_FOCUS.path)({ pageKey: installed, focused: false, notify: true })).toEqual({ status: 200, body: { focused: false } });
    // The server's page URL, once attached, is the one a click opens.
    app.attachPageUrl!(async () => 'http://127.0.0.1:5555/page/');

    const second = await needingIn(app)('Add a test');

    await until(() => (systemAlerts.length === 1 ? true : null));
    expect(systemAlerts[0]).toEqual({ alerts: [expect.objectContaining({ workItemId: second, url: `http://127.0.0.1:5555/page/#w=${second}` })], sound: true });
    expect(frames.some((frame) => frame.includes('event: needs\n'))).toBe(false);
  });

  it("passes the flow's refusal of the page's New session on", async () => {
    writeSettings({ sessions: { installHooks: false, codeMode: true }, sources: { adhoc: { repoRoot: 'D:/scratch' } } });
    const app = await start(() => {});

    app.runtime.flow.send({ type: 'adhoc', prompt: 'Primary', repoRoot: 'D:/scratch', start: true });
    await app.activity.settled();

    const page = app.page!.opened(false, false, 'sign-in-a');

    expect(await routeOf(app, NEW_SESSION.path)({ pageKey: page, folder: temp.home, opId: 'd1', provider: 'claude' })).toEqual({ status: 409, body: { error: 'Claude sessions need Install hooks turned on in Settings › Advanced.' } });
    expect(app.runtime.snapshot().workItems).toHaveLength(1);
  });
  it('shows no mic mark or voice notice and serves no voice routes when retired voice is enabled', async () => {
    writeSettings({ sessions: { installHooks: false }, sources: { adhoc: { repoRoot: 'D:/scratch' } }, voice: { enabled: true } });
    const app = await start(() => {});

    app.runtime.flow.send({ type: 'adhoc', prompt: 'Primary', repoRoot: 'D:/scratch', start: true });
    await app.activity.settled();

    const key = app.page!.opened();
    const frames: string[] = [];

    app.conversation!(key, (frame) => frames.push(frame));
    expect(await routeOf(app, SELECT.path)({ pageKey: key, opId: 's', workItemId: 1 })).toMatchObject({ status: 200 });
    // The server runs no voice: no row has a mic mark, the header has no voice notice, and the voice's commands are gone.
    expect(((await routeOf(app, PAGE_LIST.path)({})).body as { groups: Array<{ rows: Array<Record<string, unknown>> }> }).groups.flatMap((group) => group.rows).map((row) => 'voice' in row)).toEqual([false]);
    expect(frames.join('\n')).not.toMatch(/Voice:|voiceDevice/);
    for (const path of ['/dock/select', '/dock/focus', '/dock/page', '/dock/click', '/dock/search', '/dock/show', '/v1/conversation/mic', '/v1/conversation/mic-timing', '/v1/conversation/composer', '/v1/conversation/page-voice-enroll', '/v1/conversation/page-voice-computer']) {
      expect(app.routes.find((one) => one.route.path === path)).toBeUndefined();
    }
  });

  it("sends the bell's notices with their times, and refuses to dismiss an error, a notice that is gone, and a bad body", async () => {
    writeSettings({ sessions: { installHooks: false }, sources: { adhoc: { repoRoot: 'D:/scratch' } } });
    const app = await start(() => {});
    const key = app.page!.opened();
    const frames: string[] = [];
    const dismiss = routeOf(app, NOTICE_DISMISS.path);

    app.conversation!(key, (frame) => frames.push(frame));

    const hello = JSON.parse(frames[0]!.slice(frames[0]!.indexOf('data: ') + 6)) as { header: { notices: Array<Record<string, unknown>> } };

    // An unconfigured Switchboard folder: no source and no playbook, each an error the bell counts, which × cannot dismiss.
    expect(hello.header.notices.map((one) => one['id'])).toEqual(['setup:sources', 'setup:playbooks']);
    expect(hello.header.notices[0]).toMatchObject({ class: 'action', dismissible: false, at: expect.any(Number) });
    expect(await dismiss({ pageKey: key, id: 'setup:sources' })).toEqual({ status: 409, body: { error: 'This notice clears once its cause is fixed, so it cannot be dismissed.' } });
    expect(await dismiss({ pageKey: key, id: 'holder-older:x' })).toEqual({ status: 409, body: { error: 'That notice is gone.' } });
    expect(await dismiss({ pageKey: key, all: true })).toEqual({ status: 409, body: { error: 'No notice can be dismissed.' } });
    expect(await dismiss({ pageKey: key })).toEqual({ status: 400, body: { error: 'Expected {pageKey, id} or {pageKey, all}.', code: 'invalid-input' } });
    expect(await dismiss({ pageKey: key, id: '' })).toEqual({ status: 400, body: { error: 'Expected {pageKey, id} or {pageKey, all}.', code: 'invalid-input' } });
  });

  it('attaches to a held session through the server, refusing a request without the token, a bad body and an unknown session (PRD R95)', async () => {
    writeSettings({ sessions: { installHooks: false }, sources: { adhoc: { repoRoot: 'D:/scratch' } } });
    const logs: string[] = [];
    const connection = {
      welcome: { protocol: 2, build: 'b', pid: 4243 },
      compatible: true,
      spawn: async () => ({ session: 's', pid: 1 }),
      list: async () => [{ session: 'held-1', label: 'l', pid: 9, cwd: 'D:/scratch', startedAt: 0, lastInputAt: null, lastOutputAt: null, exitedAt: null, exitCode: null, clients: 0, memoryBytes: null, owner: { session: 'held-1', workItemId: 1, key: null, nativeSessionId: null, role: 'agent' }, starting: false }],
      kill: async () => 0,
      screen: async () => ({ head: '', text: '' }),
      snapshot: async () => { throw new Error('Unexpected snapshot'); },
      write: async () => { throw new Error('Unexpected write'); },
      size: async () => { throw new Error('Unexpected resize'); },
      shutdown: async () => {},
      onClose: () => {},
      close: () => {},
    };

    writeFileSync(join(temp.home, '.switchboard', 'holder.json'), JSON.stringify({ protocol: 1, build: 'b', port: 4100, token: 'holder-token', pid: 4243, startedAt: '2026-11-18T00:00:00.000Z' }));
    const app = await createServerApp({ contributions: { providers: BUILT_IN_PROVIDERS, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: (line) => logs.push(line), codeModeIdleMs: 60_000, deps: { exec: noCli, holder: { connect: async () => connection, lockHeld: async () => true } } });
    closers.push(() => app.close());
    const socketServer = await listenHttp({ identity: { server: 'switchboard', protocol: 1, version: 't', pid: 1 }, onShutdown: () => {}, routes: app.routes });
    closers.push(() => socketServer.close());
    const record = { protocol: 1, version: 't', build: 'b', configDir: 'C:/cfg', execPath: '', port: socketServer.port, token: socketServer.token, pid: 1, startedAt: '' };

    app.runtime.flow.send({ type: 'adhoc', prompt: 'held', repoRoot: 'D:/scratch', start: false });
    app.runtime['deps'].store.sessions.insertSession({
      id: 'held-1', workItemId: 1, kind: 'task', provider: 'claude', cwd: 'D:/scratch', state: 'idle', stateAt: 0, stateDetail: null, outcome: null, outcomeDetail: null, startedAt: 0, endedAt: null, released: false, releasing: false,
      question: null, reports: [], retiredIds: [], nativeSessionId: 'n', shortId: 'n', providerRecord: heldRecord(true), launchId: 'l',
    });

    expect(logs).toContain('Code Mode idle limit: 60000 ms');
    expect(await postToServer({ ...record, token: 'wrong' }, '/attach', { sessionId: 'held-1' }, 5000)).toMatchObject({ status: 401 });
    expect(await postToServer(record, '/attach', { sessionId: '' }, 5000)).toMatchObject({ status: 400, error: 'Expected {sessionId}.' });
    expect(await postToServer(record, '/attach', { sessionId: 'nope' }, 5000)).toMatchObject({ status: 404, error: 'No session nope.' });
    expect(await postToServer(record, '/attach', { sessionId: 'held-1' }, 5000)).toEqual({ status: 200, error: null, body: { port: 4100, token: 'holder-token', session: 'held-1' } });
  });

  it('lists and stops held sessions through the server, refusing a request without the token, a bad body and an unknown ID (PRD R94)', async () => {
    writeSettings({ sessions: { installHooks: false }, sources: { adhoc: { repoRoot: 'D:/scratch' } } });
    const kills: string[] = [];
    const entry = { session: 'orphan-1', label: 'switchboard · ad-hoc · adhoc 9 9273f594-1111', pid: 9, cwd: 'D:/scratch', startedAt: 0, lastInputAt: null, lastOutputAt: null, exitedAt: null, exitCode: null, clients: 0, memoryBytes: null, owner: { session: 'orphan-1', workItemId: 9, key: 'adhoc 9', nativeSessionId: '9273f594-1111', role: 'agent' }, starting: false };
    const connection = {
      welcome: { protocol: 2, build: 'b', pid: 4243 },
      compatible: true,
      spawn: async () => ({ session: 's', pid: 1 }),
      list: async () => (kills.length === 0 ? [entry] : []),
      kill: async (session: string) => {
        kills.push(session);
        return 0;
      },
      screen: async () => ({ head: '', text: '' }),
      snapshot: async () => { throw new Error('Unexpected snapshot'); },
      write: async () => { throw new Error('Unexpected write'); },
      size: async () => { throw new Error('Unexpected resize'); },
      shutdown: async () => {
        lock = false;
      },
      onClose: () => {},
      close: () => {},
    };
    let lock = true;

    writeFileSync(join(temp.home, '.switchboard', 'holder.json'), JSON.stringify({ protocol: 1, build: 'b', port: 4100, token: 'holder-token', pid: 4243, startedAt: '2026-11-18T00:00:00.000Z' }));
    mkdirSync(join(temp.home, '.switchboard', 'holder', 'cccccccccccccccc'), { recursive: true });
    writeFileSync(join(temp.home, '.switchboard', 'holder', 'cccccccccccccccc', 'holder.js'), '');
    writeFileSync(join(temp.home, '.switchboard', 'holder', 'current.json'), JSON.stringify({ build: 'cccccccccccccccc' }));
    const app = await createServerApp({ contributions: { providers: BUILT_IN_PROVIDERS, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli, holder: { connect: async () => (lock ? connection : Promise.reject(new Error('refused'))), lockHeld: async () => lock, killTree: async () => ({ error: 'not in tests' }), launch: () => {} } } });
    closers.push(() => app.close());
    const socketServer = await listenHttp({ identity: { server: 'switchboard', protocol: 1, version: 't', pid: 1 }, onShutdown: () => {}, routes: app.routes });
    closers.push(() => socketServer.close());
    const record = { protocol: 1, version: 't', build: 'b', configDir: 'C:/cfg', execPath: '', port: socketServer.port, token: socketServer.token, pid: 1, startedAt: '' };

    expect(await postToServer({ ...record, token: 'wrong' }, '/holder/list', {}, 5000)).toMatchObject({ status: 401 });
    expect(await postToServer(record, '/holder/list', {}, 5000)).toEqual({ status: 200, error: null, body: { held: [expect.objectContaining({ item: 'No work item', session: 'orphan-1', state: 'live', terminal: null, exited: false })], sessions: [expect.objectContaining({ session: 'orphan-1', key: 'adhoc 9', nativeSessionId: '9273f594-1111', state: 'live', orphan: true })], holder: connection.welcome, installed: 'cccccccccccccccc' } });
    expect(await postToServer({ ...record, token: 'wrong' }, '/holder/stop', { id: 'orphan-1' }, 5000)).toMatchObject({ status: 401 });
    expect(await postToServer(record, '/holder/stop', { id: '' }, 5000)).toMatchObject({ status: 400, error: 'Expected {id}.' });
    expect(await postToServer(record, '/holder/stop', { id: 'nope' }, 5000)).toMatchObject({ status: 404, error: 'No held session nope.' });
    expect(await postToServer(record, '/holder/open', {}, 5000)).toMatchObject({ status: 400, error: 'Expected {id}.' });
    expect(await postToServer(record, '/holder/open', { id: 'missing' }, 5000)).toMatchObject({ status: 404, error: 'No held session missing.' });
    expect(await postToServer(record, '/holder/open', { id: 'orphan-1' }, 5000)).toMatchObject({ status: 409, error: 'This held session has no terminal to open.' });
    expect(kills).toEqual([]);
    expect(await postToServer(record, '/holder/stop', { id: '9273f594' }, 5000)).toEqual({ status: 200, error: null, body: { stopped: 'orphan-1' } });
    expect(kills).toEqual(['orphan-1']);
    expect(await postToServer(record, '/holder/list', {}, 5000)).toEqual({ status: 200, error: null, body: { held: [], sessions: [], holder: connection.welcome, installed: 'cccccccccccccccc' } });
    // The holder's build b is not the installed one, so a restart starts; it ends the holder, whose installed build is incomplete here.
    expect(await postToServer({ ...record, token: 'wrong' }, '/holder/restart', {}, 5000)).toMatchObject({ status: 401 });
    // A confirmation the view no longer asks is refused, so no session is interrupted unnamed.
    expect(await postToServer(record, '/holder/restart', { detail: 'Restarting stops the held session.' }, 5000)).toMatchObject({ status: 409, error: 'The held sessions changed since you were asked. Press Restart and resume again to see them.' });
    expect(lock).toBe(true);
    expect(await postToServer(record, '/holder/restart', { detail: 'No held session is running.' }, 5000)).toEqual({ status: 200, error: null, body: { started: true } });
    expect(await postToServer(record, '/holder/restart', { detail: 'No held session is running.' }, 5000)).toMatchObject({ status: 409 });
    await vi.waitFor(() => expect((app.runtime.snapshot() as Snapshot).holder?.restart).toMatchObject({ state: 'done', resumed: 0, error: expect.stringContaining('The terminal holder is not installed') as unknown }));
    expect(lock).toBe(false);
  });

  it("answers Held sessions' page routes as the holder routes do, listing only the rows, and refuses a stale or malformed restart confirmation (PRD R94)", async () => {
    writeSettings({ sessions: { installHooks: false }, sources: { adhoc: { repoRoot: 'D:/scratch' } } });
    const kills: string[] = [];
    const entry = { session: 'orphan-1', label: 'switchboard · ad-hoc · adhoc 9 9273f594-1111', pid: 9, cwd: 'D:/scratch', startedAt: 0, lastInputAt: null, lastOutputAt: null, exitedAt: null, exitCode: null, clients: 0, memoryBytes: null, owner: { session: 'orphan-1', workItemId: 9, key: 'adhoc 9', nativeSessionId: '9273f594-1111', role: 'agent' }, starting: false };
    const connection = {
      welcome: { protocol: 2, build: 'b', pid: 4243 },
      compatible: true,
      spawn: async () => ({ session: 's', pid: 1 }),
      list: async () => (kills.length === 0 ? [entry] : []),
      kill: async (session: string) => {
        kills.push(session);
        return 0;
      },
      screen: async () => ({ head: '', text: '' }),
      snapshot: async () => { throw new Error('Unexpected snapshot'); },
      write: async () => { throw new Error('Unexpected write'); },
      size: async () => { throw new Error('Unexpected resize'); },
      shutdown: async () => {
        lock = false;
      },
      onClose: () => {},
      close: () => {},
    };
    let lock = true;

    writeFileSync(join(temp.home, '.switchboard', 'holder.json'), JSON.stringify({ protocol: 1, build: 'b', port: 4100, token: 'holder-token', pid: 4243, startedAt: '2026-11-18T00:00:00.000Z' }));
    mkdirSync(join(temp.home, '.switchboard', 'holder', 'cccccccccccccccc'), { recursive: true });
    writeFileSync(join(temp.home, '.switchboard', 'holder', 'cccccccccccccccc', 'holder.js'), '');
    writeFileSync(join(temp.home, '.switchboard', 'holder', 'current.json'), JSON.stringify({ build: 'cccccccccccccccc' }));
    const app = await createServerApp({ contributions: { providers: BUILT_IN_PROVIDERS, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli, holder: { connect: async () => (lock ? connection : Promise.reject(new Error('refused'))), lockHeld: async () => lock, killTree: async () => ({ error: 'not in tests' }), launch: () => {} } } });
    closers.push(() => app.close());
    const page = { pageKey: 'page-1' };

    expect(await routeOf(app, HELD_LIST.path)(page)).toEqual({ status: 200, body: { held: [expect.objectContaining({ item: 'No work item', session: 'orphan-1', state: 'live', terminal: null, exited: false })] } });
    expect(await routeOf(app, HELD_STOP.path)({ ...page, id: '' })).toEqual({ status: 400, body: { error: 'Expected {pageKey, id}.', code: 'invalid-input' } });
    expect(await routeOf(app, HELD_STOP.path)({ ...page, id: 'nope' })).toEqual({ status: 404, body: { error: 'No held session nope.' } });
    expect(await routeOf(app, HELD_OPEN.path)(page)).toEqual({ status: 400, body: { error: 'Expected {pageKey, id}.', code: 'invalid-input' } });
    expect(await routeOf(app, HELD_OPEN.path)({ ...page, id: 'missing' })).toEqual({ status: 404, body: { error: 'No held session missing.' } });
    expect(await routeOf(app, HELD_OPEN.path)({ ...page, id: 'orphan-1' })).toEqual({ status: 409, body: { error: 'This held session has no terminal to open.' } });
    expect(kills).toEqual([]);
    expect(await routeOf(app, HELD_STOP.path)({ ...page, id: '9273f594' })).toEqual({ status: 200, body: { stopped: 'orphan-1' } });
    expect(kills).toEqual(['orphan-1']);
    expect(await routeOf(app, HELD_LIST.path)(page)).toEqual({ status: 200, body: { held: [] } });
    // A confirmation the view no longer asks is refused, and so is one that is not text, which would otherwise skip the check.
    expect(await routeOf(app, HOLDER_RESTART.path)({ ...page, detail: 'Restarting stops the held session.' })).toEqual({ status: 409, body: { error: 'The held sessions changed since you were asked. Press Restart and resume again to see them.' } });
    expect(await routeOf(app, HOLDER_RESTART.path)({ ...page, detail: 5 })).toEqual({ status: 400, body: { error: 'Expected {pageKey, detail}.', code: 'invalid-input' } });
    expect(await routeOf(app, HOLDER_RESTART.path)(page)).toEqual({ status: 400, body: { error: 'Expected {pageKey, detail}.', code: 'invalid-input' } });
    expect(await routeOf(app, HOLDER_RESTART.path)({ ...page, detail: 'No held session is running.' })).toEqual({ status: 200, body: { started: true } });
    expect(await routeOf(app, HOLDER_RESTART.path)({ ...page, detail: 'No held session is running.' })).toMatchObject({ status: 409 });
    await vi.waitFor(() => expect((app.runtime.snapshot() as Snapshot).holder?.restart).toMatchObject({ state: 'done' }));
    expect(lock).toBe(false);
  });

  it("runs server.js with sessions.nodePath as a Code Mode session's held terminal, and opens a held session's terminal in the terminal app (PRD R95)", async () => {
    writeSettings({ sessions: { installHooks: false, nodePath: '/opt/node/bin/node' }, sources: { adhoc: { repoRoot: 'D:/scratch' } } });
    const logs: string[] = [];
    const entry = { session: 'held-1', label: 'l', pid: 9, cwd: 'D:/scratch', startedAt: 0, lastInputAt: null, lastOutputAt: null, exitedAt: null, exitCode: null, clients: 0, memoryBytes: null, owner: { session: 'held-1', workItemId: 1, key: null, nativeSessionId: null, role: 'agent' }, starting: false };
    const connection = {
      welcome: { protocol: 2, build: 'b', pid: 4243 },
      compatible: true,
      spawn: async () => ({ session: 's', pid: 1 }),
      list: async () => [entry],
      kill: async () => 0,
      screen: async () => ({ head: '', text: '' }),
      snapshot: async () => { throw new Error('Unexpected snapshot'); },
      write: async () => { throw new Error('Unexpected write'); },
      size: async () => { throw new Error('Unexpected resize'); },
      shutdown: async () => {},
      onClose: () => {},
      close: () => {},
    };

    writeFileSync(join(temp.home, '.switchboard', 'holder.json'), JSON.stringify({ protocol: 1, build: 'b', port: 4100, token: 'holder-token', pid: 4243, startedAt: '2026-11-18T00:00:00.000Z' }));
    const node: Exec = async (file, args, options) => noCli(file === '/opt/node/bin/node' ? 'node' : file, args, options);
    const terminals: unknown[] = [];
    let terminalError: string | null = null;
    const app = await createServerApp({ contributions: { providers: BUILT_IN_PROVIDERS, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: (line) => logs.push(line), launch: { openCode: () => { throw new Error('must not open VS Code'); }, openUrl: () => { throw new Error('must not open a URL'); }, openTerminal: (terminal) => { if (terminalError !== null) throw new Error(terminalError); terminals.push(terminal); } }, deps: { exec: node, holder: { connect: async () => connection, lockHeld: async () => true } } });
    closers.push(() => app.close());
    app.runtime.flow.send({ type: 'adhoc', prompt: 'held', repoRoot: 'D:/scratch', start: false });
    app.runtime['deps'].store.sessions.insertSession({
      id: 'held-1', workItemId: 1, kind: 'task', provider: 'claude', cwd: 'D:/scratch', state: 'idle', stateAt: 0, stateDetail: null, outcome: null, outcomeDetail: null, startedAt: 0, endedAt: null, released: false, releasing: false,
      question: null, reports: [], retiredIds: [], nativeSessionId: 'n-native', shortId: 'n-native', providerRecord: heldRecord(true), launchId: 'l',
    });
    const run = { executable: '/opt/node/bin/node', args: [join(temp.home, '.switchboard', 'server.js'), 'attach', 'held-1'] };

    expect(await routeOf(app, '/holder/open')({ id: 'held-1', cwd: 'D:/forged', args: ['forged'] })).toEqual({ status: 200, body: { opening: true } });
    expect(terminals).toEqual([expect.objectContaining({ sessionId: 'held-1', cwd: 'D:/scratch', ...run })]);
    // The page's Open in terminal opens the same, and fields of its own beside the ID change nothing.
    expect(await routeOf(app, HELD_OPEN.path)({ pageKey: 'page-1', id: 'held-1', cwd: 'D:/forged', args: ['forged'] })).toEqual({ status: 200, body: { opening: true } });
    expect(terminals).toEqual([terminals[0], expect.objectContaining({ sessionId: 'held-1', cwd: 'D:/scratch', ...run })]);
    terminalError = 'Windows Terminal is unavailable.';
    expect(await routeOf(app, '/holder/open')({ id: 'held-1' })).toEqual({ status: 409, body: { error: 'The terminal did not start: Windows Terminal is unavailable.' } });
    expect(await routeOf(app, HELD_OPEN.path)({ pageKey: 'page-1', id: 'held-1' })).toEqual({ status: 409, body: { error: 'The terminal did not start: Windows Terminal is unavailable.' } });
    expect(terminals).toHaveLength(2);
  });

  it('answers posts through the server', async () => {
    writeSettings({ sessions: { installHooks: false } });
    const app = await start();
    const socketServer = await listenHttp({ identity: { server: 'switchboard', protocol: 1, version: 't', pid: 1 }, onShutdown: () => {}, routes: app.routes });
    closers.push(() => socketServer.close());
    const record = { protocol: 1, version: 't', build: 'b', configDir: 'C:/cfg', execPath: '', port: socketServer.port, token: socketServer.token, pid: 1, startedAt: '' };

    // The refusal names what it refused; its wording is the route's own.
    expect(await postToServer(record, '/report', { sessionId: 's1', kind: 'stage', stage: 'x' }, 5000)).toMatchObject({ status: 409, error: expect.stringContaining('s1') });
    expect(await postToServer(record, '/report', { sessionId: 's1', kind: 'nope' }, 5000)).toMatchObject({ status: 400, error: expect.stringContaining('kind') });

    // A server of this test's that drops each connection unanswered stands in for a server that is gone.
    const gone = createNetServer((socket) => socket.destroy());

    await new Promise<void>((done) => gone.listen(0, '127.0.0.1', done));
    closers.push(() => new Promise<void>((done) => gone.close(() => done())));
    expect(await postToServer({ ...record, port: (gone.address() as AddressInfo).port }, '/report', {}, 1000)).toBeNull();
  });
});
