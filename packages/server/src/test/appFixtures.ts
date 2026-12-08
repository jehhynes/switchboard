import { BUILT_IN_PROVIDERS } from './providers.js';
import { BUILT_IN_CODE_HOSTS, BUILT_IN_PLUGINS } from './sourcePlugins.js';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join, resolve } from 'node:path';
import { claude } from '@switchboard/claude';
import type { Exec } from '@switchboard/claude';
import { codex } from '@switchboard/codex';
import type { SessionRunner } from '@switchboard/core';
import type { Contributions } from '../contributions.js';
import { Store } from '@switchboard/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServerApp } from '../root.js';
import type { SystemNotifier } from '../alerts/systemAlerts.js';
import { windowOf, windowsDir } from '../access/workspaces.js';
import { loadConfig } from '../settings/config.js';
import { postToServer } from '../lifecycle/client.js';
import { listenHttp } from '../routes/http.js';
import type { RouteContext, RouteHandler } from '../routes/routeHandler.js';
import type { ScopeSource } from '../access/pageScopes.js';
import { declared } from '../routes/test/declared.js';
import { SOURCE_SET } from '@switchboard/protocol/listHeaderRoutes';
import type { Snapshot } from '../read-model/snapshot.js';
import { gitBashRoot, claimBody, reportBody } from '../sessions/report.js';
import { appServerRunner, tempHome, until } from './helpers.js';
import type { ServerApp } from '../lifecycle/serve.js';
import type { ServiceParts, Services } from '../root.js';
import { LINK_KINDS } from './linkKinds.js';
import { WORK_ACTIONS } from './workActions.js';
import { migrated } from './migrated.js';
import { heldRecord } from '@switchboard/claude';

/** The server's answer to a declared route's body, as its router passes the body on once the caller's access and page key check out. */
/** By default the caller is this computer's page that holds the body's `pageKey`; a scoped route is checked against the app's pages' scopes. */
export const routeOf =
  (app: { routes?: readonly RouteHandler[] | undefined; page?: { scopes: ScopeSource } | undefined }, path: string) =>
  (body: unknown, context: RouteContext = { key: String((body as { pageKey?: unknown } | null)?.pageKey ?? ''), remote: false }) => {
    const handler = app.routes!.find((one) => one.route.path === path)!;

    return handler.answer(body, context.scopes === undefined && app.page !== undefined ? { ...context, scopes: app.page.scopes } : context).then((reply) => declared(handler.route, reply));
  };
/** A page's source icon, which turns a source on or off as the list header posts it. */
export const toggleSource = (app: ServerApp, body: Record<string, unknown>) => routeOf(app, SOURCE_SET.path)(body);






export let temp: ReturnType<typeof tempHome>;
export let closers: (() => void | Promise<void>)[] = [];
/** The needs-you alerts the server showed as system notifications, through `notifier`; no test shows a real one. */
export const systemAlerts: Array<{ alerts: unknown[]; sound: boolean }> = [];
export const notifier: SystemNotifier = { notify: (alerts, sound) => systemAlerts.push({ alerts: [...alerts], sound }) };

/** Gives each test of the calling file a new home with a database at the current schema, and runs its closers after it. A test file calls it, so a worker without isolation runs it per file. */
export function useAppHome(): void {
  beforeEach(() => {
    systemAlerts.length = 0;
    temp = tempHome();
    // The server's database at the current schema, copied, so starting the app does not create it.
    mkdirSync(join(temp.home, '.switchboard'), { recursive: true });
    migrated.write(join(temp.home, '.switchboard', 'switchboard.db'));
    // No test may start the real Codex. Outside Windows the default `codex` is found on PATH, also while a test's settings fail to load.
    vi.stubEnv('PATH', (process.env['PATH'] ?? '').split(delimiter).filter((dir) => !['codex', 'codex.cmd', 'codex.exe'].some((name) => existsSync(join(dir, name)))).join(delimiter));
  });

  afterEach(async () => {
    for (const close of closers.splice(0).reverse()) {
      await close();
    }

    vi.unstubAllEnvs();
    temp.remove();
  });
}

/** Answers only the server's Node.js check. */
export const noCli: Exec = async (file, args) => {
  if (file === 'node' && args.join(' ') === '--version') {
    return { code: 0, stdout: 'v24.0.0\n', stderr: '', missing: false, timedOut: false };
  }

  throw new Error(`unexpected call ${file} ${args.join(' ')}`);
};

/**
 * The built-in providers with fakes for Codex: an app-server start gives the session a thread at once, and the hooks' trust exchange answers
 * trusted, so no test starts a real `codex` (testing.md § Codex app-server); `runner`, when given, runs Claude's held sessions.
 */
export function fakeProviders(runner?: SessionRunner): Contributions['providers'] {
  return [
    ['claude', claude(runner === undefined ? {} : { runner })],
    ['codex', codex({ thread: appServerRunner(), trust: async () => null })],
  ];
}

/**
 * An unstarted ad-hoc work item in `cwd` given a running held Claude session, as a start leaves it, with the ad-hoc reports and no process; returns
 * the session's ID.
 */
export function runningSession(app: { services: Services; store: Store }, cwd: string, id = 'held-1'): string {
  const store = app.store;

  app.services.flow.send({ type: 'adhoc', prompt: 'Prepare fix', repoRoot: cwd, start: false });
  const ticket = store.work.tickets('adhoc').at(-1)!;

  store.sessions.insertSession({
    id, workItemId: store.work.workItemsForTicket(ticket.id)[0]!.id, kind: 'task', provider: 'claude', cwd, state: 'running', stateAt: 0, stateDetail: null, outcome: null, outcomeDetail: null, startedAt: 0,
    endedAt: null, released: false, releasing: false, question: null, reports: ['stage', 'worktree', 'done', 'approval', 'link'], retiredIds: [], nativeSessionId: `${id}-native`,
    shortId: `${id}-short`, providerRecord: heldRecord(true), launchId: 'launch-1',
  });

  return id;
}

export function writeSettings(settings: unknown): void {
  mkdirSync(join(temp.home, '.switchboard'), { recursive: true });
  writeFileSync(join(temp.home, '.switchboard', 'settings.json'), typeof settings === 'string' ? settings : JSON.stringify(settings));
}


export async function start(log: (line: string) => void = () => {}) {
  // A settings file the server cannot use leaves the default installHooks on, so the Codex hooks' trust exchange is stubbed too.
  const app = await createServerApp({ notifier, contributions: { providers: fakeProviders(), linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log, deps: { exec: noCli } });
  closers.push(() => app.close());

  return app;
}

/** Makes a new work item start needing the operator: built once, then moved to the operator's turn and built again; resolves its ID. */
export const needingIn = (app: Awaited<ReturnType<typeof start>>) => async (title: string): Promise<number> => {
  // The in-thread snapshot builder runs at the setImmediate a change asks for and publishes in the microtasks after it, before this one.
  const published = () => new Promise((done) => setImmediate(done));

  app.services.flow.send({ type: 'adhoc', prompt: title, repoRoot: 'D:/scratch', start: false });
  await app.activity.settled();
  await published();

  const id = (app.services.snapshot() as { workItems: { id: number; ticket: { title: string } }[] }).workItems.find((one) => one.ticket.title === title)!.id;
  const writer = Store.open(join(temp.home, '.switchboard', 'switchboard.db'));

  writer.work.updateWorkItem(id, { status: 'awaiting-approval' });
  writer.close();
  app.services.flow.send({ type: 'adhoc', prompt: `${title} (rebuild)`, repoRoot: 'D:/scratch', start: false });
  await app.activity.settled();
  await published();
  return id;
};
