import { BUILT_IN_PROVIDERS } from './providers.js';
import { BUILT_IN_CODE_HOSTS, BUILT_IN_PLUGINS } from './sourcePlugins.js';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createServer } from 'node:net';
import type { AddressInfo, Socket } from 'node:net';
import type { Exec } from '@volant/claude';
import { Store } from '../db/store.js';
import type { SessionRunner } from '@volant/domain/contract/provider';
import { describe, expect, it, vi } from 'vitest';
import { createServerApp } from '../root.js';
import { windowOf, windowsDir } from '../access/workspaces.js';
import type { CodeWindow } from '../access/workspaces.js';
import { checkScope } from '../access/pageScopes.js';
import type { WorkItemScope } from '../access/pageScopes.js';
import type { Launcher, WorkspaceNotWritten } from '../launch.js';
import { loadConfig } from '../settings/config.js';
import { postToServer } from '../lifecycle/client.js';
import { listenHttp } from '../routes/http.js';
import type { Snapshot } from '../read-model/snapshot.js';
import { gitBashRoot, claimBody, reportBody } from '../sessions/report.js';
import { tempHome, until } from './helpers.js';
import type { ServerApp } from '../lifecycle/serve.js';
import type { ServiceParts } from '../root.js';
import { useAppHome, notifier, routeOf, temp, closers, noCli, fakeProviders, writeSettings, start, runningSession } from './appFixtures.js';
import { heldRecord, NOT_HELD } from '@volant/claude';
import { recordPath } from '@volant/holder';
import type { SessionEntry } from '@volant/holder';
import type { HolderConnection } from '../sessions/holder.js';
import { FOLDERS, NEW_SESSION, PAGE_SESSION } from '@volant/shared/routes/newSessionRoutes';
import { SELECT } from '@volant/shared/routes/selectionRoutes';
import { CONSOLE_INPUT, RESUME } from '@volant/shared/routes/sessionInputRoutes';
import { LOCAL_FILE } from '@volant/shared/routes/fileRoutes';
import { LOCAL_FILES_PAIRED_ONLY } from '../files/localFiles.js';
import { POOL_ACTION, ROW_ACTION, ROW_COMMAND, ROW_OPEN } from '@volant/shared/routes/workItemActionRoutes';
import { DONE_SEARCH, PAGE_LIST } from '@volant/shared/routes/listHeaderRoutes';
import { LINK_KINDS } from './linkKinds.js';
import { WORK_ACTIONS } from './workActions.js';
import { BUILT_IN_ACTIONS } from '../work-item-actions/builtInActions.js';
import { workAction, workActionRegistry } from '../work-item-actions/workActions.js';
import type { ActionRow } from '../work-item-actions/workActions.js';

useAppHome();

/** A server on the test's home whose own close the test may call first, as a server restart does. */
async function reopened() {
  const app = await createServerApp({ notifier, contributions: { providers: fakeProviders(), linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli } });
  const closeOnce = app.close.bind(app);
  let closing: Promise<void> | null = null;
  const close = (): Promise<void> => (closing ??= Promise.resolve(closeOnce()));

  closers.push(close);
  return Object.assign(app, { close });
}

describe('createServerApp', () => {
  it('searches Done rows before the Done list for the page', async () => {
    writeSettings({ sessions: { installHooks: false }, sources: { adhoc: { repoRoot: 'D:/scratch' } } });
    const app = await start();

    app.services.flow.send({ type: 'adhoc', prompt: 'Rotate the signing key', repoRoot: 'D:/scratch', start: false });
    await app.activity.settled();
    const writer = Store.open(join(temp.home, '.volant', 'volant.db'));
    const old = Date.now() - 90 * 86_400_000;

    writer.work.updateWorkItem(1, { status: 'done', doneAt: old, doneReason: 'operator' });
    writer.close();
    // Another work item builds a snapshot without the old one.
    app.services.flow.send({ type: 'adhoc', prompt: 'Something else', repoRoot: 'D:/scratch', start: false });
    await app.activity.settled();

    // The page's search further back finds the rows the snapshot left out, as the page's rows.
    const page = app.page!.opened(false, false, 'sign-in-a');

    expect(await routeOf(app, DONE_SEARCH.path)({ pageKey: page, text: 'signing KEY', since: 0 })).toMatchObject({ status: 200, body: { more: false, rows: [{ workItemId: 1, title: 'Rotate the signing key', search: expect.stringContaining('Rotate the signing key') }] } });
    expect((await routeOf(app, DONE_SEARCH.path)({ pageKey: page, text: 'signing' })).status).toBe(400);
    expect((await routeOf(app, DONE_SEARCH.path)({ pageKey: page, text: 'signing', since: Number.NaN })).status).toBe(400);
    expect(await routeOf(app, DONE_SEARCH.path)({ pageKey: page, text: 'x'.repeat(10_001), since: 0 })).toEqual({ status: 400, body: { error: 'Expected {pageKey, text, since}, the search text and the epoch milliseconds to search from.', code: 'invalid-input' } });
    expect(await routeOf(app, DONE_SEARCH.path)({ pageKey: page, text: 'signing', since: Date.now() - 30 * 86_400_000 })).toEqual({ status: 200, body: { rows: [], more: false } });
    // The page's New session form makes a task that waits for Start.
    expect(await routeOf(app, NEW_SESSION.path)({ pageKey: page, opId: 'p1', folder: temp.home, provider: 'claude', prompt: 'From the page', run: 'wait' })).toMatchObject({ status: 200, body: { run: 'wait' } });
    await app.activity.settled();
    expect((app.services.snapshot() as { workItems: { ticket: { title: string } }[] }).workItems.map((one) => one.ticket.title)).toContain('From the page');
  });

  it('offers to open none of the sessions an earlier server ended or registered without a provider record', async () => {
    writeSettings({ sessions: { installHooks: false }, sources: { adhoc: { repoRoot: 'D:/scratch' } } });
    const path = join(temp.home, '.volant', 'volant.db');
    const first = await reopened();

    for (const prompt of ['Background work', 'Registered work', 'Exec work']) {
      first.services.flow.send({ type: 'adhoc', prompt, repoRoot: 'D:/scratch', start: false });
    }
    await first.activity.settled();
    await first.close();

    const ended = [
      { workItemId: 1, id: 'bg', provider: 'claude', cause: 'Volant Code no longer runs Claude background sessions (claude --bg), so it ended this one. Open it in a terminal to resume it in the terminal host.' },
      { workItemId: 3, id: 'exec', provider: 'codex', cause: 'Volant Code no longer runs codex exec, so it ended this Codex session. Open it in a terminal to resume it with codex resume.' },
    ] as const;
    const registered = { workItemId: 2, id: 'reg', provider: 'claude', cause: null } as const;
    const writer = Store.open(path);
    writer.transaction(() => {
      for (const { workItemId, id, provider, cause } of [...ended, registered]) {
        writer.sessions.insertSession({
          id, workItemId, kind: 'task', provider, cwd: 'D:/scratch', state: 'ended', stateAt: 0, stateDetail: null, outcome: 'stopped', outcomeDetail: cause, startedAt: 0, endedAt: 0,
          released: true, releasing: false, question: null, reports: [], retiredIds: [], nativeSessionId: `${id}-native`, shortId: `${id}-sh`, providerRecord: null, launchId: null,
        });
      }
    });
    writer.close();

    const app = await reopened();
    // Their rows offer no terminal, resume or console.
    const shown = (app.services.snapshot() as unknown as { workItems: { sessions: { id: string; view: { console?: unknown; messageResumes: boolean; held: boolean; noMessages: string | null; noConsole: string | null } }[] }[] }).workItems.flatMap((item) => item.sessions);
    expect(shown.map((one) => [one.id, one.view.console ?? null, one.view.messageResumes, one.view.held, one.view.noMessages !== null, one.view.noConsole !== null]).sort()).toEqual([['bg', null, false, false, true, true], ['exec', null, false, false, true, true], ['reg', null, false, false, true, true]]);
    const store = Store.open(path);
    expect(['bg', 'reg', 'exec'].map((id) => store.sessions.session(id)?.state)).toEqual(['ended', 'ended', 'ended']);
    store.close();
  });

  it('creates one standalone session or task from the page and keeps its recent folders, the newest first', async () => {
    writeSettings({ sessions: { provider: 'codex' }, sources: { adhoc: { repoRoot: temp.home } } });
    const other = join(temp.home, 'other');
    mkdirSync(other, { recursive: true });
    const app = await createServerApp({ notifier, contributions: { providers: fakeProviders(), linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli } });
    closers.push(() => app.close());
    const page = app.page!.opened(false, false, 'sign-in-a');
    const frames: string[] = [];
    const scopes = () => frames.filter((frame) => frame.includes('event: scope\n')).map((frame) => (JSON.parse(frame.slice(frame.indexOf('data: ') + 6)) as { scope: { workItemId: number } | null }).scope?.workItemId);

    app.conversation!(page, (frame) => frames.push(frame));
    const first = await routeOf(app, NEW_SESSION.path)({ pageKey: page, opId: 'one', folder: temp.home, provider: 'codex', model: 'gpt-6.2-sol' });
    expect(first).toMatchObject({ status: 200, body: { workItemId: 1, run: 'now' } });
    // The page that asked shows the new work item.
    expect(scopes()).toEqual([1]);
    expect(await routeOf(app, NEW_SESSION.path)({ pageKey: page, opId: 'one', folder: temp.home, provider: 'codex', model: 'gpt-6.2-sol' })).toEqual(first);
    expect((await routeOf(app, NEW_SESSION.path)({ pageKey: page, opId: 'two', folder: temp.home, provider: 'codex', model: null, prompt: 'Find the bug' })).status).toBe(200);
    expect((await routeOf(app, NEW_SESSION.path)({ pageKey: page, opId: 'three', folder: other, provider: 'codex', prompt: 'Sweep the logs', run: 'queue', model: 'gpt-6.2-sol' })).status).toBe(200);
    expect((await routeOf(app, NEW_SESSION.path)({ pageKey: page, opId: 'bad', folder: join(temp.home, 'gone'), provider: 'codex' })).status).toBe(400);
    // A provider the server has not registered is refused by name, never started as Claude.
    expect(await routeOf(app, NEW_SESSION.path)({ pageKey: page, opId: 'unknown', folder: temp.home, provider: 'gemini', prompt: 'Find the bug' })).toEqual({ status: 400, body: { error: 'Choose Claude or Codex.' } });
    for (const path of ['/dock/new-session', '/dock/folders']) {
      expect(app.routes.find((one) => one.route.path === path)).toBeUndefined();
    }
    const places = (await routeOf(app, FOLDERS.path)({ pageKey: page })).body as { recent: string[] };
    expect(places.recent).toEqual([realpathSync.native(other), realpathSync.native(temp.home)]);
    const writer = Store.open(join(temp.home, '.volant', 'volant.db'));
    expect(writer.work.workItem(1)).toMatchObject({ interactive: true, model: 'gpt-6.2-sol' });
    expect(writer.work.workItem(2)).toMatchObject({ interactive: true, taskPrompt: 'Find the bug' });
    expect(writer.work.workItem(3)).toMatchObject({ interactive: false, model: 'gpt-6.2-sol', taskPrompt: 'Sweep the logs' });
    writer.close();
  });

  it('answers two overlapping New session requests with one operation ID with one work item', async () => {
    writeSettings({ sessions: { provider: 'codex' }, sources: { adhoc: { repoRoot: temp.home } } });
    const app = await reopened();
    const session = { opId: 'one', folder: temp.home, provider: 'codex' };
    // The page retried before the first answer came: the second request starts before the first has answered, from the page reconnected.
    const [first, second] = await Promise.all([
      routeOf(app, NEW_SESSION.path)({ pageKey: app.page!.opened(false, false, 'sign-in-a'), ...session }),
      routeOf(app, NEW_SESSION.path)({ pageKey: app.page!.opened(false, false, 'sign-in-a'), ...session }),
    ]);

    expect(first).toMatchObject({ status: 200, body: { run: 'now' } });
    expect(second).toEqual(first);
    await app.activity.settled();

    // One ad-hoc ticket with one work item, the one both answered.
    const writer = Store.open(join(temp.home, '.volant', 'volant.db'));
    const keys = writer.work.adhocKeys();
    expect(keys).toHaveLength(1);
    expect(writer.work.workItemsForTicket(writer.work.findTicket('adhoc', keys[0]!)!.id).map((item) => item.id)).toEqual([(first.body as { workItemId: number }).workItemId]);
    writer.close();
  });

  it('creates one work item for a New session or task request repeated after a lost answer, a reconnect and a server restart, and refuses its operation ID with other details', async () => {
    writeSettings({ sessions: { provider: 'codex' }, sources: { adhoc: { repoRoot: temp.home } } });
    const app = await reopened();
    const session = { opId: 'one', folder: temp.home, provider: 'codex' };
    const task = { opId: 'two', folder: temp.home, provider: 'codex', prompt: 'Sweep the logs', run: 'wait' };
    const page = app.page!.opened(false, false, 'sign-in-a');
    const first = await routeOf(app, NEW_SESSION.path)({ pageKey: page, ...session });
    const firstTask = await routeOf(app, NEW_SESSION.path)({ pageKey: page, ...task });

    expect(first).toMatchObject({ status: 200, body: { workItemId: 1, run: 'now' } });
    expect(firstTask).toMatchObject({ status: 200, body: { workItemId: 2, run: 'wait' } });
    // The answer was lost: the same page, then the page reconnected under a new key, asks again.
    expect(await routeOf(app, NEW_SESSION.path)({ pageKey: page, ...session })).toEqual(first);
    const reconnected = app.page!.opened(false, false, 'sign-in-a');
    expect(await routeOf(app, NEW_SESSION.path)({ pageKey: reconnected, ...session })).toEqual(first);
    expect(await routeOf(app, NEW_SESSION.path)({ pageKey: reconnected, ...task })).toEqual(firstTask);
    // The operation ID with other details is refused, and another device's is its own.
    const reused = { status: 409, body: { error: 'This form was already sent with other details. Open it again to send these.' } };
    expect(await routeOf(app, NEW_SESSION.path)({ pageKey: reconnected, ...task, prompt: 'Sweep the other logs' })).toEqual(reused);
    expect(await routeOf(app, NEW_SESSION.path)({ pageKey: reconnected, ...session, provider: 'claude' })).toEqual(reused);
    expect(await routeOf(app, NEW_SESSION.path)({ pageKey: app.page!.opened(false, false, 'sign-in-b'), ...task })).toMatchObject({ status: 200, body: { workItemId: 3 } });
    await app.activity.settled();
    await app.close();

    // After a server restart.
    const restarted = await reopened();
    const after = restarted.page!.opened(false, false, 'sign-in-a');
    expect(await routeOf(restarted, NEW_SESSION.path)({ pageKey: after, ...session })).toEqual(first);
    expect(await routeOf(restarted, NEW_SESSION.path)({ pageKey: after, ...task })).toEqual(firstTask);
    await restarted.activity.settled();

    const writer = Store.open(join(temp.home, '.volant', 'volant.db'));
    expect(writer.work.workItem(3)).toMatchObject({ taskPrompt: 'Sweep the logs' });
    expect(writer.work.workItem(4)).toBeNull();
    writer.close();
  });

  it("starts New session in this work item… once for a request repeated after a reconnect and a server restart, and refuses its operation ID with other details", async () => {
    writeSettings({ sessions: { provider: 'codex' }, sources: { adhoc: { repoRoot: temp.home } } });
    const app = await reopened();
    const page = app.page!.opened(false, false, 'sign-in-a');

    expect((await routeOf(app, NEW_SESSION.path)({ pageKey: page, opId: 'one', folder: temp.home, provider: 'codex', prompt: 'Find the bug' })).status).toBe(200);
    await app.activity.settled();

    const writer = Store.open(join(temp.home, '.volant', 'volant.db'));

    writer.sessions.updateSession(writer.sessions.sessionsFor(1)[0]!.id, { state: 'idle' });

    /** Shows work item 1 on `key` and posts New session in this work item… with `text`, as a page that shows it does. */
    const send = async (server: ServerApp, key: string, text: string) => {
      const { scopeGen } = (await routeOf(server, SELECT.path)({ pageKey: key, opId: 's', workItemId: 1 })).body as { scopeGen: number };

      return routeOf(server, PAGE_SESSION.path)({ pageKey: key, scopeGen, opId: 'n', text, provider: 'codex' });
    };
    const made = await send(app, page, 'Start over');

    expect(made).toMatchObject({ status: 200, body: { workItemId: 1 } });
    expect(await send(app, app.page!.opened(false, false, 'sign-in-a'), 'Start over')).toEqual(made);
    expect(await send(app, page, 'Start again')).toEqual({ status: 409, body: { error: 'This form was already sent with other details. Open it again to send these.' } });
    await app.activity.settled();
    await app.close();

    const restarted = await reopened();

    expect(await send(restarted, restarted.page!.opened(false, false, 'sign-in-a'), 'Start over')).toEqual(made);
    await restarted.activity.settled();
    expect(writer.sessions.sessionsFor(1)).toHaveLength(2);
    writer.close();
  });

  it("starts the page's New session in this work item… as a new session of the work item it shows, keeping the earlier one", async () => {
    writeSettings({ sessions: { provider: 'codex' }, sources: { adhoc: { repoRoot: temp.home } } });
    const app = await createServerApp({ notifier, contributions: { providers: fakeProviders(), linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli } });
    closers.push(() => app.close());
    const page = app.page!.opened(false, false, 'sign-in-a');

    expect((await routeOf(app, NEW_SESSION.path)({ pageKey: page, opId: 'one', folder: temp.home, provider: 'codex', prompt: 'Find the bug' })).status).toBe(200);
    await app.activity.settled();

    const writer = Store.open(join(temp.home, '.volant', 'volant.db'));
    const first = writer.sessions.sessionsFor(1)[0]!;

    writer.sessions.updateSession(first.id, { state: 'idle' });

    const scopeGen = (await routeOf(app, SELECT.path)({ pageKey: page, opId: 's', workItemId: 1 })).body as { scopeGen: number };
    expect(await routeOf(app, PAGE_SESSION.path)({ pageKey: page, scopeGen: scopeGen.scopeGen, opId: 'u', text: 'Start over', provider: 'gemini' })).toEqual({ status: 400, body: { error: 'Choose Claude or Codex.' } });
    const made = await routeOf(app, PAGE_SESSION.path)({ pageKey: page, scopeGen: scopeGen.scopeGen, opId: 'n', text: 'Start over', provider: 'codex' });

    expect(made).toMatchObject({ status: 200, body: { workItemId: 1 } });
    expect(writer.sessions.sessionsFor(1).map((one) => one.id)).toEqual([first.id, (made.body as { sessionId: string }).sessionId]);
    // No new work item: the conversation stays the one the operator had selected.
    expect(writer.work.workItem(2)).toBeNull();
    writer.close();
  });

  it("refuses the page's Resume of an ended session its provider cannot reach with the reason the provider's view gives", async () => {
    writeSettings({ sources: { adhoc: { repoRoot: temp.home } } });
    const app = await start();
    const page = app.page!.opened(false, false, 'sign-in-a');

    app.services.flow.send({ type: 'adhoc', prompt: 'Unheld', repoRoot: temp.home, start: false });

    const writer = Store.open(join(temp.home, '.volant', 'volant.db'));

    // A Claude session Volant Code never held in its terminal holder, which its provider has no resume for.
    writer.sessions.insertSession({
      id: 'u1', workItemId: 1, kind: 'task', provider: 'claude', cwd: temp.home, state: 'ended', stateAt: 0, stateDetail: null, outcome: null, outcomeDetail: null, startedAt: 0,
      endedAt: 0, released: true, releasing: false, question: null, reports: [], retiredIds: [], nativeSessionId: 'u1-native', shortId: 'u1-short', providerRecord: null, launchId: null,
    });
    writer.close();

    const { scopeGen } = (await routeOf(app, SELECT.path)({ pageKey: page, opId: 's', workItemId: 1 })).body as { scopeGen: number };

    expect(await routeOf(app, RESUME.path)({ pageKey: page, opId: 'r', scopeGen, sessionId: 'u1' })).toEqual({ status: 409, body: { error: NOT_HELD } });
  });

  it("takes the page console's keys on the page's routes, refusing a session its provider shows no console for", async () => {
    writeSettings({ sources: { adhoc: { repoRoot: temp.home } } });
    const app = await start();
    const page = app.page!.opened(false, false, 'sign-in-a');

    app.services.flow.send({ type: 'adhoc', prompt: 'Unheld', repoRoot: temp.home, start: false });

    const writer = Store.open(join(temp.home, '.volant', 'volant.db'));

    // A Claude session Volant Code never held in its terminal holder, which has no console.
    writer.sessions.insertSession({
      id: 'u1', workItemId: 1, kind: 'task', provider: 'claude', cwd: temp.home, state: 'ended', stateAt: 0, stateDetail: null, outcome: null, outcomeDetail: null, startedAt: 0,
      endedAt: 0, released: true, releasing: false, question: null, reports: [], retiredIds: [], nativeSessionId: 'u1-native', shortId: 'u1-short', providerRecord: null, launchId: null,
    });
    writer.close();

    const { scopeGen } = (await routeOf(app, SELECT.path)({ pageKey: page, opId: 's', workItemId: 1 })).body as { scopeGen: number };

    expect(app.routes.some((one) => one.route.path === CONSOLE_INPUT.path)).toBe(true);
    expect(await routeOf(app, CONSOLE_INPUT.path)({ pageKey: page, opId: 'k', scopeGen, sessionId: 'u1', launch: null, data: 'x' })).toEqual({ status: 409, body: { error: NOT_HELD } });
  });

  it("opens the console on an earlier held session the page shows and types its keys into it, not the current one's", async () => {
    writeSettings({ sources: { adhoc: { repoRoot: temp.home } } });

    const live = (session: string): SessionEntry => ({ session, label: 'l', pid: 900, cwd: temp.home, startedAt: 0, lastInputAt: null, lastOutputAt: null, exitedAt: null, exitCode: null, clients: 0, memoryBytes: null, owner: { session, workItemId: 1, key: null, nativeSessionId: null, role: 'agent' }, starting: false });
    const typed: Array<[string, string, boolean | undefined]> = [];
    const connection = {
      welcome: { protocol: 3, build: 'b', pid: 4243 },
      compatible: true,
      list: async () => [live('old'), live('new')],
      write: async (session: string, data: string, key?: boolean) => (typed.push([session, data, key]), { rev: 1 }),
      kill: async () => 0,
      onClose: () => {},
      close: () => {},
    } as unknown as HolderConnection;

    // The holder's view connection, on a test-owned loopback port: each session's screen is its own ID.
    const sockets = new Set<Socket>();
    const holder = createServer((socket) => {
      let buffer = '';

      sockets.add(socket);

      socket.on('data', (chunk) => {
        buffer += chunk.toString('utf8');

        for (let index = buffer.indexOf('\n'); index !== -1; index = buffer.indexOf('\n')) {
          const message = JSON.parse(buffer.slice(0, index)) as { type: string; session?: string };

          buffer = buffer.slice(index + 1);

          if (message.type === 'hello') {
            socket.write(JSON.stringify({ type: 'welcome', protocol: 3, build: 'b', pid: 4243 }) + '\n');
          } else if (message.type === 'view') {
            for (const line of [{ type: 'resized', cols: 80, rows: 24 }, { type: 'replay', data: `screen of ${message.session}` }, { type: 'replayed' }]) {
              socket.write(JSON.stringify(line) + '\n');
            }
          }
        }
      });
    });

    await new Promise<void>((done) => holder.listen(0, '127.0.0.1', done));
    closers.push(() => new Promise<void>((done) => (holder.close(() => done()), sockets.forEach((socket) => socket.destroy()))));
    writeFileSync(recordPath(join(temp.home, '.volant')), JSON.stringify({ protocol: 3, build: 'b', port: (holder.address() as AddressInfo).port, token: 'holder-token', pid: 4243, startedAt: '2026-11-18T00:00:00.000Z' }));

    const app = await createServerApp({ notifier, contributions: { providers: fakeProviders(), linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli, holder: { connect: async () => connection, lockHeld: async () => true } } });

    closers.push(() => app.close());

    // A held session still waiting at a permission prompt, and the newer session a Retry started beside it.
    runningSession(app, temp.home, 'old');
    app.store.sessions.insertSession({
      id: 'new', workItemId: 1, kind: 'task', provider: 'claude', cwd: temp.home, state: 'running', stateAt: 1, stateDetail: null, outcome: null, outcomeDetail: null, startedAt: 1,
      endedAt: null, released: false, releasing: false, question: null, reports: [], retiredIds: [], nativeSessionId: 'new-native', shortId: 'new-short', providerRecord: heldRecord(true), launchId: 'launch-2',
    });
    await app.services.held.read();

    const page = app.page!.opened(false, false, 'sign-in-a');
    const { scopeGen } = (await routeOf(app, SELECT.path)({ pageKey: page, opId: 's', workItemId: 1, sessionId: 'old' })).body as { scopeGen: number };
    const events: Array<[string, unknown]> = [];
    const scope = checkScope(app.page!.scopes, page, 'work-item', { sessionId: 'old' });

    expect(scope).toMatchObject({ sessionId: 'old' });
    const opened = app.page!.console!({ ...(scope as WorkItemScope), sessionId: 'old' }, (event, data) => (events.push([event, data]), true), () => undefined);
    // The earlier session's own screen, not the current one's.
    await vi.waitFor(() => expect(events.map(([event]) => event)).toEqual(['terminal', 'size', 'data', 'replayed']));
    expect(events[2]).toEqual(['data', { data: 'screen of old' }]);
    expect(await routeOf(app, CONSOLE_INPUT.path)({ pageKey: page, opId: 'k', scopeGen, sessionId: 'old', launch: 'launch-1', data: '1' })).toEqual({ status: 200, body: { done: true } });
    expect(typed).toEqual([['old', '1', true]]);
    // The page shows the earlier session, so the current one is outside its scope.
    expect((await routeOf(app, CONSOLE_INPUT.path)({ pageKey: page, opId: 'n', scopeGen, sessionId: 'new', launch: 'launch-2', data: '1' })).status).toBe(403);
    expect(typed).toHaveLength(1);
    opened.close();
  });

  it("opens a listed row's link, runs a pool ticket's control and Open in VS Code for the page only as each row offers it now", async () => {
    writeSettings({ sessions: { installHooks: false }, sources: { adhoc: { repoRoot: 'D:/scratch' } } });
    const opened: string[] = [];
    const app = await createServerApp({ notifier, contributions: { providers: BUILT_IN_PROVIDERS, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli }, launch: { openUrl: (url) => opened.push(url), openCode: (target) => { opened.push(`code ${target}`); } } });

    closers.push(() => app.close());
    app.services.flow.send({ type: 'adhoc', prompt: 'Fix the badge', repoRoot: 'D:/scratch', start: false });
    await app.activity.settled();

    const ticketId = (app.services.snapshot() as { workItems: { ticket: { id: number } }[] }).workItems[0]!.ticket.id;
    const writer = Store.open(join(temp.home, '.volant', 'volant.db'));

    writer.work.addLink({ ticketId, label: 'PR #5', target: 'https://github.com/o/r/pull/5', reportedAt: 1, mentioned: false });
    writer.close();
    // Another work item builds a snapshot with the link.
    app.services.flow.send({ type: 'adhoc', prompt: 'Something else', repoRoot: 'D:/scratch', start: false });
    await app.activity.settled();

    const page = app.page!.opened();

    expect(await routeOf(app, ROW_OPEN.path)({ pageKey: page, opId: 'o1', workItemId: 1, url: 'https://github.com/o/r/pull/5' })).toEqual({ status: 200, body: { opened: true } });
    expect(opened).toEqual(['https://github.com/o/r/pull/5']);
    expect(await routeOf(app, ROW_OPEN.path)({ pageKey: page, opId: 'o2', workItemId: 1, url: 'https://evil.test/' })).toEqual({ status: 409, body: { error: 'This work item no longer links to this.' } });
    expect(await routeOf(app, ROW_OPEN.path)({ pageKey: page, opId: 'o3', workItemId: 99, url: 'https://github.com/o/r/pull/5' })).toEqual({ status: 409, body: { error: 'This work item is no longer in the list.' } });
    // Ready for review is no longer ordered by hand, so the server has no route that moves a row.
    expect(app.routes!.map((one) => one.route.path).filter((path) => path.startsWith('/v1/conversation/row-')).sort()).toEqual(['/v1/conversation/row-action', '/v1/conversation/row-command', '/v1/conversation/row-open']);
    expect(await routeOf(app, POOL_ACTION.path)({ pageKey: page, opId: 'o4', ticketId: 99, id: 'start' })).toEqual({ status: 409, body: { error: 'The ticket is no longer in the pool.', code: 'not-offered' } });

    // Open in VS Code runs on the page's selected work item; an ad-hoc work item with no session has no window to open.
    expect(await routeOf(app, SELECT.path)({ pageKey: page, opId: 'o5', workItemId: 1 })).toMatchObject({ status: 200 });
    expect(await routeOf(app, ROW_COMMAND.path)({ pageKey: page, scopeGen: 1, opId: 'o6', workItemId: 1 })).toEqual({ status: 409, body: { error: 'This work item can no longer do that.' } });
    expect(opened).toHaveLength(1);
  });

  it("opens VS Code on the work item's window for the page with no command queued, and its report only on the page", async () => {
    writeSettings({ sessions: { installHooks: false }, sources: { adhoc: { repoRoot: 'D:/scratch' } } });
    const opened: CodeWindow[] = [];
    let fail: string | null = null;
    let late: string | null = null;
    let held: Promise<void> | null = null;
    let writeFailure: WorkspaceNotWritten | undefined;
    const openCode: Launcher['openCode'] = (window) => {
      if (writeFailure !== undefined) return writeFailure;
      if (fail !== null) throw new Error(fail);
      if (late !== null) return Promise.reject(new Error(late));
      if (held !== null) {
        opened.push(window);
        return held;
      }
      opened.push(window);
    };
    const app = await createServerApp({ notifier, contributions: { providers: BUILT_IN_PROVIDERS, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli }, launch: { openUrl: () => { throw new Error('must not open a URL'); }, openCode } });

    closers.push(() => app.close());
    app.services.flow.send({ type: 'adhoc', prompt: 'Fix the $5 badge', repoRoot: 'D:/scratch', start: false });
    await app.activity.settled();

    const worktree = join(temp.home, 'wt-101');
    const drafts = join(temp.home, 'drafts');
    const report = join(drafts, 'reply.md');

    mkdirSync(worktree, { recursive: true });
    mkdirSync(drafts, { recursive: true });
    writeFileSync(report, '# Reply\n');
    writeFileSync(join(drafts, 'other.md'), 'not the report');

    const ticketId = (app.services.snapshot() as { workItems: { ticket: { id: number } }[] }).workItems[0]!.ticket.id;
    const writer = Store.open(join(temp.home, '.volant', 'volant.db'));

    writer.work.linkWorktree({ ticketId, path: worktree, branch: '101', linkedBy: 'report' });
    writer.work.updateWorkItem(1, { status: 'awaiting-approval' });
    writer.work.setApproval({ workItemId: 1, prompt: '/publish', summary: null, draft: report, state: 'none', approved: false });
    writer.close();
    // Another work item builds a snapshot with the worktree and the report, at the setImmediate it asks for, so the page selects in the worktree.
    app.services.flow.send({ type: 'adhoc', prompt: 'Something else', repoRoot: 'D:/scratch', start: false });
    await app.activity.settled();
    await new Promise((done) => setImmediate(done));

    const page = app.page!.opened();
    const selected = await routeOf(app, SELECT.path)({ pageKey: page, opId: 's1', workItemId: 1 });
    const scopeGen = (selected.body as { scopeGen: number }).scopeGen;

    expect(await routeOf(app, ROW_COMMAND.path)({ pageKey: page, scopeGen, opId: 'c1', workItemId: 1 })).toEqual({ status: 200, body: { done: true } });
    expect(opened).toHaveLength(1);
    // The launcher writes the window's workspace file in the Volant Code folder and starts VS Code on it; nothing waits for a claim.
    expect(opened[0]).toMatchObject({ title: 'Fix the $5 badge', folders: [worktree] });
    expect(opened[0]!.file).toMatch(/[\\/]\.volant[\\/]windows[\\/][^\\/]+\.code-workspace$/);
    expect(existsSync(join(temp.home, '.volant', 'window-queue.json'))).toBe(false);

    // Open report opens on the page, where the local-file route reads that one draft outside the work item's folders, no other.
    const local = (path: string) => routeOf(app, LOCAL_FILE.path)({ path }, { key: page, remote: false });
    const outside = { status: 404, body: { error: 'No such file in this conversation’s folders.' } };

    expect(await local(report)).toMatchObject({ status: 200, body: { kind: 'markdown', contents: '# Reply\n' } });
    expect(await local(join(drafts, 'other.md'))).toEqual(outside);
    expect(await local(drafts)).toEqual(outside);
    // A page that shows no work item reads nothing; a paired device is told what it may read.
    expect(await routeOf(app, LOCAL_FILE.path)({ path: report }, { key: app.page!.opened(), remote: false })).toEqual(outside);
    expect(await routeOf(app, LOCAL_FILE.path)({ path: join(drafts, 'other.md') }, { key: page, remote: true })).toEqual({ status: 404, body: { error: LOCAL_FILES_PAIRED_ONLY } });
    // A file that is one of the work item's artifacts says so, once its folder lists it, so the page shows its artifact's tab.
    const plan = join(worktree, '.wip', 'artifacts', 'w1', 'chat', 'plan.md');

    mkdirSync(join(plan, '..'), { recursive: true });
    writeFileSync(plan, '# Plan\n');
    await vi.waitFor(async () => expect((await local(plan)).body).toMatchObject({ kind: 'markdown', artifact: 'chat/plan.md' }), { timeout: 5_000 });
    expect((await local(report)).body).not.toHaveProperty('artifact');

    // A draft a session names inside the Volant Code folder, which holds the server's keys, never opens.
    const keys = join(temp.home, '.volant', 'server-keys.md');
    const store = Store.open(join(temp.home, '.volant', 'volant.db'));

    writeFileSync(keys, 'fake token');
    store.work.setApproval({ workItemId: 1, prompt: '/publish', summary: null, draft: keys, state: 'none', approved: false });
    store.close();
    app.services.flow.send({ type: 'adhoc', prompt: 'A third', repoRoot: 'D:/scratch', start: false });
    await app.activity.settled();
    expect(await local(keys)).toEqual(outside);

    // A VS Code that does not start says why.
    fail = 'Code.exe was not found beside code on PATH.';
    expect(await routeOf(app, ROW_COMMAND.path)({ pageKey: page, scopeGen, opId: 'c3', workItemId: 1 })).toEqual({ status: 409, body: { error: 'VS Code did not start: Code.exe was not found beside code on PATH.' } });

    // Nor does one that is found but fails once it has been started, which answers 409 with the reason, not 200.
    fail = null;
    late = 'spawn C:\\VS Code\\Code.exe EACCES';
    expect(await routeOf(app, ROW_COMMAND.path)({ pageKey: page, scopeGen, opId: 'c4', workItemId: 1 })).toEqual({ status: 409, body: { error: 'VS Code did not start: spawn C:\\VS Code\\Code.exe EACCES' } });

    // A repeat of an opId while VS Code is still starting waits for the same answer and starts it once, whether it starts or fails.
    late = null;
    for (const [opId, outcome] of [['c5', null], ['c6', 'spawn Code.exe EPERM']] as const) {
      let settle!: (error: Error | null) => void;
      held = new Promise<void>((resolve, reject) => { settle = (error) => (error === null ? resolve() : reject(error)); });
      const before = opened.length;
      const first = routeOf(app, ROW_COMMAND.path)({ pageKey: page, scopeGen, opId, workItemId: 1 });
      const second = routeOf(app, ROW_COMMAND.path)({ pageKey: page, scopeGen, opId, workItemId: 1 });
      await until(() => (opened.length > before ? true : null));
      settle(outcome === null ? null : new Error(outcome));
      const answers = await Promise.all([first, second]);
      expect(answers[0]).toEqual(outcome === null ? { status: 200, body: { done: true } } : { status: 409, body: { error: `VS Code did not start: ${outcome}` } });
      expect(answers[1]).toEqual(answers[0]);
      expect(opened.length - before).toBe(1);
      // Once answered, the opId keeps its answer and starts nothing.
      expect(await routeOf(app, ROW_COMMAND.path)({ pageKey: page, scopeGen, opId, workItemId: 1 })).toEqual(answers[0]);
      expect(opened.length - before).toBe(1);
    }
    held = null;

    writeFailure = { message: 'The workspace file was not written: access denied', cause: new Error('access denied') };
    expect(await routeOf(app, ROW_COMMAND.path)({ pageKey: page, scopeGen, opId: 'c7', workItemId: 1 })).toEqual({ status: 409, body: { error: 'The workspace file was not written: access denied' } });
  });

  it("runs a row's control by its ID, and refuses one its row does not offer now with not-offered", async () => {
    writeSettings({ sessions: { installHooks: false }, sources: { adhoc: { repoRoot: 'D:/scratch' } } });
    const app = await createServerApp({ notifier, contributions: { providers: BUILT_IN_PROVIDERS, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli } });

    closers.push(() => app.close());

    for (const title of ['First', 'Second']) {
      app.services.flow.send({ type: 'adhoc', prompt: title, repoRoot: 'D:/scratch', start: false });
      await app.activity.settled();
    }

    const page = app.page!.opened();
    const status = (id: number) => {
      const reader = Store.open(join(temp.home, '.volant', 'volant.db'));
      const item = reader.work.workItem(id);

      reader.close();
      return item?.status;
    };

    expect(await routeOf(app, SELECT.path)({ pageKey: page, opId: 's1', workItemId: 1 })).toMatchObject({ status: 200 });
    // An unstarted work item offers Mark done but not Approve.
    expect(await routeOf(app, ROW_ACTION.path)({ pageKey: page, scopeGen: 1, opId: 'a1', workItemId: 1, id: 'approve' })).toEqual({ status: 409, body: { error: 'This work item can no longer do that.', code: 'not-offered' } });
    expect(await routeOf(app, ROW_ACTION.path)({ pageKey: page, scopeGen: 1, opId: 'a2', workItemId: 1, id: 'mark-done' })).toEqual({ status: 200, body: { done: true } });
    await app.activity.settled();
    expect(status(1)).toBe('done');
    // Done now, it no longer offers Mark done.
    expect(await routeOf(app, ROW_ACTION.path)({ pageKey: page, scopeGen: 1, opId: 'a3', workItemId: 1, id: 'mark-done' })).toEqual({ status: 409, body: { error: 'This work item can no longer do that.', code: 'not-offered' } });
    // A value that is not an action ID, and a body that names no action, do not parse.
    expect(await routeOf(app, ROW_ACTION.path)({ pageKey: page, scopeGen: 1, opId: 'a4', workItemId: 1, id: 'Reopen' })).toMatchObject({ status: 400, body: { code: 'invalid-input' } });
    expect(await routeOf(app, ROW_ACTION.path)({ pageKey: page, scopeGen: 1, opId: 'a5', workItemId: 1 })).toMatchObject({ status: 400, body: { code: 'invalid-input' } });

    // Complete the second work item before it leaves the list.
    expect(await routeOf(app, SELECT.path)({ pageKey: page, opId: 's2', workItemId: 2 })).toMatchObject({ status: 200 });
    expect(await routeOf(app, ROW_ACTION.path)({ pageKey: page, scopeGen: 2, opId: 'a6', workItemId: 2, id: 'mark-done' })).toEqual({ status: 200, body: { done: true } });
    await app.activity.settled();
    expect(status(2)).toBe('done');
    expect(await routeOf(app, ROW_ACTION.path)({ pageKey: page, scopeGen: 2, opId: 'a7', workItemId: 2, id: 'mark-done' })).toEqual({ status: 409, body: { error: 'This work item can no longer do that.', code: 'not-offered' } });

    // Done long ago, the selected work item leaves the list the server builds, so no control of its row is offered.
    const writer = Store.open(join(temp.home, '.volant', 'volant.db'));

    writer.work.updateWorkItem(2, { doneAt: Date.now() - 90 * 86_400_000 });
    writer.close();
    // Another work item builds a list without it.
    app.services.flow.send({ type: 'adhoc', prompt: 'Third', repoRoot: 'D:/scratch', start: false });
    await app.activity.settled();
    expect(await routeOf(app, ROW_ACTION.path)({ pageKey: page, scopeGen: 2, opId: 'a8', workItemId: 2, id: 'reopen' })).toEqual({ status: 409, body: { error: 'This work item is no longer in the list.', code: 'not-offered' } });
  });

  it("customizes the selected work item through its row's Customize… and Pin, refuses a sixth pin, and resets it, on every page's list", async () => {
    writeSettings({ sessions: { installHooks: false }, sources: { adhoc: { repoRoot: 'D:/scratch' } } });
    const app = await createServerApp({ notifier, contributions: { providers: BUILT_IN_PROVIDERS, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli } });

    closers.push(() => app.close());
    for (const prompt of ['Fix the inbox badge', 'Two', 'Three', 'Four', 'Five', 'Six']) app.services.flow.send({ type: 'adhoc', prompt, repoRoot: 'D:/scratch', start: false });
    await app.activity.settled();

    const page = app.page!.opened();
    const other = app.page!.opened();
    type Listed = { workItemId: number | null; title: string; sourceTitle?: string; tile?: { icon: unknown[] | null; color: string }; pinnedAt?: number };
    const listed = async (key: string, id = 1) => ((await routeOf(app, PAGE_LIST.path)({ pageKey: key })).body as { groups: { rows: Listed[] }[] }).groups.flatMap((group) => group.rows).find((row) => row.workItemId === id)!;

    expect(await routeOf(app, SELECT.path)({ pageKey: page, opId: 's1', workItemId: 1 })).toMatchObject({ status: 200 });
    expect(await routeOf(app, ROW_ACTION.path)({ pageKey: page, scopeGen: 1, opId: 'a1', workItemId: 1, id: 'customize', text: ' Badge ', icon: 'rocket', color: 'green', pinned: true })).toEqual({ status: 200, body: { done: true } });
    await app.activity.settled();
    expect(await listed(other)).toMatchObject({ title: 'Badge', sourceTitle: 'Fix the inbox badge', tile: { color: 'green' }, pinnedAt: expect.any(Number) as unknown });
    expect((await listed(other)).tile?.icon?.length).toBeGreaterThan(0);
    expect(await routeOf(app, ROW_ACTION.path)({ pageKey: page, scopeGen: 1, opId: 'a2', workItemId: 1, id: 'customize', text: 'x'.repeat(121) })).toMatchObject({ status: 409, body: { error: 'Keep the name to 120 characters.' } });
    expect(await routeOf(app, ROW_ACTION.path)({ pageKey: page, scopeGen: 1, opId: 'a3', workItemId: 1, id: 'customize', icon: 'no-such-icon' })).toMatchObject({ status: 409, body: { error: 'There is no icon named no-such-icon.' } });
    // Reset: the name, the icon and the colour cleared, the pin kept.
    expect(await routeOf(app, ROW_ACTION.path)({ pageKey: page, scopeGen: 1, opId: 'a4', workItemId: 1, id: 'customize', text: '', icon: null, color: null })).toEqual({ status: 200, body: { done: true } });
    await app.activity.settled();
    expect(await listed(other)).toEqual(expect.not.objectContaining({ sourceTitle: expect.anything() as unknown, tile: expect.anything() as unknown }));
    expect(await listed(other)).toMatchObject({ title: 'Fix the inbox badge', pinnedAt: expect.any(Number) as unknown });

    // Pin on four more, then a sixth is refused with why.
    for (const id of [2, 3, 4, 5, 6]) {
      const scopeGen = ((await routeOf(app, SELECT.path)({ pageKey: page, opId: `s${id}`, workItemId: id })).body as { scopeGen: number }).scopeGen;
      const pinned = await routeOf(app, ROW_ACTION.path)({ pageKey: page, scopeGen, opId: `p${id}`, workItemId: id, id: 'pin' });

      expect(pinned).toEqual(id < 6 ? { status: 200, body: { done: true } } : { status: 409, body: { error: 'Up to 5 work items can be pinned. Unpin one first.' } });
      await app.activity.settled();
    }

    expect('pinnedAt' in (await listed(other, 6))).toBe(false);
  });

  it('shows an action registered at the composition root in its menu group and runs it on a row that offers it', async () => {
    writeSettings({ sessions: { installHooks: false }, sources: { adhoc: { repoRoot: 'D:/scratch' } } });
    const ran: Array<{ ticket: string; text: string }> = [];
    // A plugin's action: offered on an unstarted work item only, it asks for a reason, and adds it as a comment through the flow.
    const archive = workAction<string>('acme-archive', {
      offer: (row) => ('item' in row && row.item.status === 'unstarted' ? { label: 'Archive…', icon: 'archive', group: 'state', main: false, form: { question: 'Archive', subtitle: null, detail: 'Why it waits.', action: 'Archive', danger: false, clear: null, fields: [{ kind: 'text', key: 'text', sets: 'reason', text: null }] } } : null),
      input: (sent) => ((sent.text ?? '').trim() === '' ? { refused: 'Give a reason.' } : { value: sent.text!.trim() }),
      run: (text, row: ActionRow, ports) => {
        ran.push({ ticket: row.ticket, text });
        return 'item' in row ? ports.send({ type: 'comment', workItemId: row.item.id, text: `Archived: ${text}` }) : 'Not a work item.';
      },
    });
    const app = await createServerApp({ notifier, contributions: { providers: BUILT_IN_PROVIDERS, linkKinds: LINK_KINDS, workActions: workActionRegistry([...BUILT_IN_ACTIONS, archive]) }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli } });

    closers.push(() => app.close());
    app.services.flow.send({ type: 'adhoc', prompt: 'First', repoRoot: 'D:/scratch', start: false });
    await app.activity.settled();

    const page = app.page!.opened();
    const listed = async () => ((await routeOf(app, PAGE_LIST.path)({ pageKey: page })).body as { groups: { rows: { workItemId: number | null; ticket: string; actions: { id: string; group: string }[] }[] }[] }).groups.flatMap((group) => group.rows).find((row) => row.workItemId === 1)!;

    // The main action leads; the new one joins the state group after the built-in actions registered before it.
    expect((await listed()).actions.map((action) => action.id)).toEqual(['start-with-prompt', 'start', 'mark-done', 'snooze', 'acme-archive', 'customize', 'pin', 'comment', 'delete']);
    expect((await listed()).actions.find((action) => action.id === 'acme-archive')).toEqual({
      id: 'acme-archive',
      label: 'Archive…',
      icon: 'archive',
      group: 'state',
      form: { question: 'Archive', subtitle: null, detail: 'Why it waits.', action: 'Archive', danger: false, clear: null, fields: [{ kind: 'text', key: 'text', text: null }] },
    });
    expect(await routeOf(app, SELECT.path)({ pageKey: page, opId: 's1', workItemId: 1 })).toMatchObject({ status: 200 });
    expect(await routeOf(app, ROW_ACTION.path)({ pageKey: page, scopeGen: 1, opId: 'a1', workItemId: 1, id: 'acme-archive', text: '  ' })).toEqual({ status: 409, body: { error: 'Give a reason.' } });
    expect(await routeOf(app, ROW_ACTION.path)({ pageKey: page, scopeGen: 1, opId: 'a2', workItemId: 1, id: 'acme-archive', text: ' Waits for the vendor. ' })).toEqual({ status: 200, body: { done: true } });
    await app.activity.settled();
    // It runs on the row as the list shows it.
    expect(ran).toEqual([{ ticket: (await listed()).ticket, text: 'Waits for the vendor.' }]);

    const reader = Store.open(join(temp.home, '.volant', 'volant.db'));

    expect(reader.work.commentsFor(1).map((comment) => comment.text)).toEqual(['Archived: Waits for the vendor.']);
    reader.close();

    // Once the work item is done, the row no longer offers it, and the server refuses it.
    expect(await routeOf(app, ROW_ACTION.path)({ pageKey: page, scopeGen: 1, opId: 'a3', workItemId: 1, id: 'mark-done' })).toEqual({ status: 200, body: { done: true } });
    await app.activity.settled();
    expect((await listed()).actions.map((action) => action.id)).not.toContain('acme-archive');
    expect(await routeOf(app, ROW_ACTION.path)({ pageKey: page, scopeGen: 1, opId: 'a4', workItemId: 1, id: 'acme-archive', text: 'Again' })).toEqual({ status: 409, body: { error: 'This work item can no longer do that.', code: 'not-offered' } });
    expect(ran).toHaveLength(1);
  });

});
