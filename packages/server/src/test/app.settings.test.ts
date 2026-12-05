import { zohoPlugin } from '@switchboard/zoho';
import { BUILT_IN_PROVIDERS } from './providers.js';
import { BUILT_IN_CODE_HOSTS, BUILT_IN_PLUGINS } from './sourcePlugins.js';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Exec } from '@switchboard/claude';
import { IFRAME, SETTINGS_CHECK, SETTINGS_READ, SETTINGS_SAVE, SNOOZE, SNOOZED, Store, UNSNOOZE } from '@switchboard/core';
import type { ExtensionRoute } from '@switchboard/core';
import type { SessionRunner } from '@switchboard/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServerApp } from '../app.js';
import { windowOf, windowsDir } from '../access/workspaces.js';
import { loadConfig } from '../settings/config.js';
import { postToServer } from '../lifecycle/client.js';
import { call } from '../lifecycle/http.js';
import { listenHttp } from '../routes/http.js';
import { declared } from '../routes/test/declared.js';
import type { Snapshot } from '../read-model/snapshot.js';
import { gitBashRoot, claimBody, reportBody, ticketBody } from '../sessions/report.js';
import { openStream, tempHome, until } from './helpers.js';
import type { ServerApp } from '../lifecycle/serve.js';
import type { Reply } from '../routes/http.js';
import type { RuntimeDeps } from '../runtime.js';
import { routeOf, toggleSource, temp, closers, noCli, writeSettings, start } from './appFixtures.js';
import { SEND } from '@switchboard/protocol/sessionRoutes';
import { LINK_KINDS } from './linkKinds.js';
import { WORK_ACTIONS } from './workActions.js';

/** The needs-you alerts the server shows as system notifications; no test shows a real one. */
const systemAlerts = vi.hoisted(() => [] as Array<{ alerts: unknown[]; sound: boolean }>);

vi.mock('../alerts/systemAlerts.js', () => ({ systemNotifier: () => ({ notify: (alerts: unknown[], sound: boolean) => systemAlerts.push({ alerts: [...alerts], sound }) }) }));

beforeEach(() => {
  systemAlerts.length = 0;
});


/** The app's answer to an extension route, from the extension port unless `loopback` is false, held to the route's declaration. */
function extension(app: ServerApp, route: ExtensionRoute<unknown, unknown>, body: unknown = {}, loopback = true): Promise<Reply> {
  const handler = app.extensionRoutes?.find((one) => one.route === route);

  if (handler === undefined) {
    throw new Error(`The app does not serve ${route.path}.`);
  }

  return handler.answer(body, { loopback }).then((reply) => declared(route, reply));
}

describe('createServerApp', () => {
  describe('plugin reloads', () => {
    /** Import progress of the plugin modules writePlugin writes, which run in this process. */
    const progress = globalThis as unknown as { pluginGates?: Record<string, Promise<void>>; pluginStages?: Record<string, 'importing' | 'imported'> };

    /** Holds the import of the plugin named `name` at a top-level await until the function it returns is called. */
    function gate(name: string): () => void {
      let open = (): void => undefined;

      (progress.pluginGates ??= {})[name] = new Promise<void>((done) => (open = done));
      return () => open();
    }

    const stage = (name: string) => progress.pluginStages?.[name] ?? null;

    afterEach(() => {
      delete progress.pluginGates;
      delete progress.pluginStages;
    });

    /** A plugin module of `kind`, whose import waits at a gate() of its name and records its stage. */
    function writePlugin(name: string, kind: string): string {
      const dir = join(temp.home, 'plugins');
      const stages = `(globalThis.pluginStages ??= {})[${JSON.stringify(name)}]`;
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, `${name}.mjs`),
        `${stages} = 'importing';\nawait globalThis.pluginGates?.[${JSON.stringify(name)}];\n${stages} = 'imported';\n` +
          `export default { kind: '${kind}', label: '${kind}', optionsError: (options, name) => (typeof options.userId === 'string' ? null : 'sources.' + name + '.userId must be set.'), ` +
          `create: (name) => ({ source: { name, keyOfBranch: () => null, context: async () => ({ context: '' }), poll: async () => ({ tickets: [] }) } }) };`,
      );

      return `~/plugins/${name}.mjs`;
    }

    const kinds = async (app: Awaited<ReturnType<typeof createServerApp>>) => ((await routeOf(app, '/v1/conversation/page-settings-read')({})).body as { sourceKinds: string[] }).sourceKinds;
    const settingsError = (app: Awaited<ReturnType<typeof createServerApp>>) => (app.runtime.snapshot() as { errors: { settings: string | null } }).errors.settings;

    it('accepts settings after a plugin missing at startup has been built', async () => {
      const value = { plugins: ['~/plugins/later.mjs'], sessions: { installHooks: false }, sources: { later: { userId: '1' } } };
      writeSettings(value);
      const app = await start();

      expect(settingsError(app)).toContain('it could not be loaded');
      expect(await kinds(app)).toEqual(['github', 'zoho']);
      writePlugin('later', 'later');
      // Vitest caches missing dynamic imports; Node retries them.
      vi.resetModules();
      expect(await routeOf(app, '/v1/conversation/page-settings-check')({ settings: value })).toEqual({ status: 200, body: { issues: [] } });
      const read = (await routeOf(app, '/v1/conversation/page-settings-read')({})).body as { settings: { version: string }; configDir: string };
      expect(await routeOf(app, '/v1/conversation/page-settings-save')({ value, version: read.settings.version, configDir: read.configDir })).toMatchObject({ status: 200, body: { saved: true } });
      await until(async () => (await kinds(app)).includes('later') ? true : null);
      expect(settingsError(app)).toBeNull();
    });

    it('keeps the plugins in force when the reloaded file is rejected (PRD R42)', async () => {
      const forum = writePlugin('forum', 'forum');
      writeSettings({ plugins: [forum], sessions: { installHooks: false }, sources: { forum: { userId: '1' } } });
      const app = await createServerApp({ contributions: { providers: BUILT_IN_PROVIDERS, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli } });
      closers.push(() => app.close());

      writeSettings({ plugins: [], sessions: { installHooks: false }, sources: { forum: { userId: '1' }, zoho: { kind: 'github' } } });
      await until(() => settingsError(app));

      expect(settingsError(app)).toContain('sources.zoho: zoho is a source kind');
      expect(await kinds(app)).toEqual(['github', 'zoho', 'forum']);
    });

    it('applies the newest file when a later change arrives while an earlier plugin is still importing', async () => {
      const slow = writePlugin('slow', 'slow');
      const fast = writePlugin('fast', 'fast');
      const release = gate('slow');
      writeSettings({ sessions: { installHooks: false } });
      const app = await createServerApp({ contributions: { providers: BUILT_IN_PROVIDERS, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli } });
      closers.push(() => app.close());

      writeSettings({ plugins: [slow], sessions: { installHooks: false }, sources: { slow: { userId: '1' } } });
      await until(() => (stage('slow') === 'importing' ? true : null));
      writeSettings({ plugins: [fast], sessions: { installHooks: false }, sources: { fast: { userId: '1' } } });
      await until(async () => ((await kinds(app)).includes('fast') ? true : null));
      release();
      await until(() => (stage('slow') === 'imported' ? true : null));
      // The earlier reload resumes once its import ends; a window of a few turns of the event loop shows it applies nothing.
      await new Promise((done) => setTimeout(done, 50));

      expect(await kinds(app)).toEqual(['github', 'zoho', 'fast']);
      expect((app.runtime.snapshot() as { sourceStates: { name: string }[] }).sourceStates.map((source) => source.name)).toEqual(['fast']);
    });

    it('applies the settings of the file it resolved the plugins for, when the file changes as the import ends', async () => {
      const slow = writePlugin('slow', 'slow');
      const release = gate('slow');
      writeSettings({ sessions: { installHooks: false } });
      const app = await createServerApp({ contributions: { providers: BUILT_IN_PROVIDERS, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli } });
      closers.push(() => app.close());
      const sources = () => (app.runtime.snapshot() as { sourceStates: { name: string }[] }).sourceStates.map((source) => source.name);

      writeSettings({ plugins: [slow], sessions: { installHooks: false }, sources: { slow: { userId: '1' } } });
      await until(() => (stage('slow') === 'importing' ? true : null));
      // The next file names no plugin; its own reload waits for the watcher's quiet time, so the first one ends before it.
      writeSettings({ sessions: { installHooks: false } });
      release();
      await until(async () => ((await kinds(app)).includes('slow') ? true : null));

      expect(sources()).toEqual(['slow']);
      await until(async () => ((await kinds(app)).includes('slow') ? null : true));
      expect(sources()).toEqual([]);
    });

    it('checks a save against the sources that are on once the draft plugin has imported', async () => {
      const slow = writePlugin('slow', 'slow');
      const release = gate('slow');
      writeSettings({ sessions: { installHooks: false }, sources: { zoho: { orgId: '1' } } });
      const app = await createServerApp({ contributions: { providers: BUILT_IN_PROVIDERS, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli } });
      closers.push(() => app.close());
      const version = ((await routeOf(app, '/v1/conversation/page-settings-read')({})).body as { settings: { version: string } }).settings.version;

      const saving = routeOf(app, '/v1/conversation/page-settings-save')({ value: { plugins: [slow], sessions: { installHooks: false }, sources: { zoho: { orgId: '1' } } }, version });
      await until(() => (stage('slow') === 'importing' ? true : null));
      expect(await toggleSource(app, { name: 'zoho', enabled: true })).toEqual({ status: 200, body: { done: true } });
      release();

      expect(await saving).toMatchObject({ status: 409, body: { errors: [expect.stringMatching(/^sources\.zoho\./)] } });
    });
  });

  it('reads, reloads and writes settings and playbooks in a configDir outside the Switchboard folder', async () => {
    const configDir = join(temp.home, 'repo', 'switchboard');
    mkdirSync(configDir, { recursive: true });
    writeFileSync(join(configDir, 'settings.json'), JSON.stringify({ sessions: { installHooks: false }, sources: { zoho: { repoRoot: 'D:/support', orgId: '1' } } }));
    writeSettings({ sessions: { installHooks: false } });
    const app = await createServerApp({ contributions: { providers: BUILT_IN_PROVIDERS, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, configDir, log: () => {}, deps: { exec: noCli } });
    closers.push(() => app.close());

    expect((app.runtime.snapshot() as { sourceStates: unknown }).sourceStates).toEqual([{ name: 'zoho', kind: 'zoho', label: 'Zoho Desk', icon: zohoPlugin.icon, enabled: false }]);
    expect((app.runtime.snapshot() as { configDir: string }).configDir).toBe(configDir);

    writeFileSync(
      join(configDir, 'settings.json'),
      JSON.stringify({ sessions: { installHooks: false }, sources: { zoho: { repoRoot: 'D:/support', orgId: '1' } }, playbooks: { 'dev:develop': { description: 'Build it', template: 'Build.' } } }),
    );
    await until(() => ((app.runtime.snapshot() as { playbooks: unknown[] }).playbooks.length === 1 ? true : null));

    expect(await toggleSource(app, { name: 'zoho', kind: 'zoho', enabled: true })).toEqual({ status: 200, body: { done: true } });
    expect((app.runtime.snapshot() as { sourceStates: unknown }).sourceStates).toEqual([{ name: 'zoho', kind: 'zoho', label: 'Zoho Desk', icon: zohoPlugin.icon, enabled: true }]);
    expect(JSON.parse(readFileSync(join(temp.home, '.switchboard', 'settings.json'), 'utf8'))).toEqual({ sessions: { installHooks: false } });
  });

  it('lists the URLs of tickets snoozed now, leaving out woken, unsnoozed and URL-less tickets (PRD R56)', async () => {
    writeSettings({ sessions: { installHooks: false } });
    const store = Store.open(join(temp.home, '.switchboard', 'switchboard.db'));
    const ticket = (sourceKey: string, url: string, snoozed: boolean, snoozedUntil: number | null) =>
      store.work.insertTicket({ source: 'github', sourceKey, ref: `#${sourceKey}`, repo: '', sourceId: null, title: 't', url, assigned: true, pool: false, snoozed, snoozedUntil, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' });

    ticket('1', 'https://github.com/o/r/issues/1', true, null);
    ticket('2', 'https://github.com/o/r/issues/2', true, 2000);
    ticket('3', 'https://github.com/o/r/issues/3', true, 1000);
    ticket('4', 'https://github.com/o/r/issues/4', false, null);
    ticket('5', '', true, null);
    store.close();

    const app = await createServerApp({ contributions: { providers: BUILT_IN_PROVIDERS, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli, now: () => 1000 } });
    closers.push(() => app.close());

    expect(await extension(app, SNOOZED)).toEqual({ status: 200, body: { urls: ['https://github.com/o/r/issues/1', 'https://github.com/o/r/issues/2'] } });
  });

  it('snoozes and unsnoozes an assigned or pool ticket by URL, ignoring case, and finds no ticket out of scope (PRD R66)', async () => {
    writeSettings({ sessions: { installHooks: false } });
    const store = Store.open(join(temp.home, '.switchboard', 'switchboard.db'));
    const ticket = (sourceKey: string, assigned: boolean, pool: boolean) =>
      store.work.insertTicket({ source: 'github', sourceKey, ref: `#${sourceKey}`, repo: '', sourceId: null, title: 't', url: `https://github.com/O/r/issues/${sourceKey}`, assigned, pool, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' });

    ticket('1', true, false);
    ticket('2', false, true);
    ticket('3', false, false);
    store.close();

    const app = await createServerApp({ contributions: { providers: BUILT_IN_PROVIDERS, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli, now: () => 1000 } });
    closers.push(() => app.close());

    const done = { status: 200, body: { done: true } };

    expect(await extension(app, SNOOZE, { url: 'https://github.com/o/r/issues/1', until: 5000 })).toEqual(done);
    expect(await extension(app, SNOOZE, { url: 'https://github.com/O/r/issues/2', until: null }, false)).toEqual(done);
    expect(await extension(app, SNOOZE, { url: 'https://github.com/O/r/issues/3', until: null })).toEqual({ status: 404, body: { error: 'Switchboard has no ticket for https://github.com/O/r/issues/3.' } });
    expect(await extension(app, SNOOZE, { url: 'https://github.com/O/r/issues/1', until: 1000 })).toEqual({ status: 409, body: { error: 'The snooze time has passed.' } });
    expect(await extension(app, SNOOZE, { url: 'https://github.com/O/r/issues/1' })).toEqual({ status: 400, body: { error: 'Expected {url, until}, where until is epoch milliseconds or null.', code: 'invalid-input' } });
    expect(await extension(app, SNOOZED)).toEqual({ status: 200, body: { urls: ['https://github.com/O/r/issues/1', 'https://github.com/O/r/issues/2'] } });

    expect(await extension(app, UNSNOOZE, { url: 'https://github.com/o/r/issues/1' })).toEqual(done);
    expect(await extension(app, UNSNOOZE, { url: 'https://github.com/O/r/issues/3' })).toEqual({ status: 404, body: { error: 'Switchboard has no ticket for https://github.com/O/r/issues/3.' } });
    expect(await extension(app, UNSNOOZE, { url: '' })).toEqual({ status: 400, body: { error: 'Expected {url}.', code: 'invalid-input' } });
    expect(await extension(app, SNOOZED)).toEqual({ status: 200, body: { urls: ['https://github.com/O/r/issues/2'] } });
  });

  it("answers the iframe check with web.iframeBrowser, naming the page's origins only on the extension port (PRD R125)", async () => {
    writeSettings({ sessions: { installHooks: false }, web: { iframeBrowser: true, port: 4321 } });
    const app = await start();

    expect(await extension(app, IFRAME)).toEqual({ status: 200, body: { enabled: true, origins: ['http://127.0.0.1:4321', 'http://localhost:4321'] } });
    expect(await extension(app, IFRAME, {}, false)).toEqual({ status: 200, body: { enabled: true } });
    app.attachPageUrl!(async () => 'http://127.0.0.1:5555/page/');
    expect(await extension(app, IFRAME)).toEqual({ status: 200, body: { enabled: true, origins: ['http://127.0.0.1:5555', 'http://localhost:5555'] } });
    app.attachPageUrl!(() => Promise.reject(new Error('not served')));
    expect(await extension(app, IFRAME)).toEqual({ status: 503, body: { error: "The web page's address is unknown: Error: not served", enabled: false, origins: [] } });
  });

  it("tells every page's Settings to read again when settings.json changes", async () => {
    writeSettings({ sessions: { installHooks: false } });
    const app = await start();
    const pageFrames: string[] = [];

    app.conversation!(app.page!.opened(false), (frame) => pageFrames.push(frame));
    writeSettings({ sessions: { installHooks: false, concurrency: 3 } });
    await until(() => (pageFrames.some((frame) => frame.includes('\nevent: settings-reloaded\n')) ? true : null));
    // The page's view reads the settings again too.
    writeSettings({ sessions: { installHooks: false, concurrency: 3 }, web: { foldReplyDetails: true } });
    await until(() => (pageFrames.some((frame) => frame.includes('\nevent: settings\n') && frame.includes('"foldReplyDetails":true')) ? true : null));
  });

  it('reads, checks and saves settings.json with its playbooks for the Settings window, refusing a stale version', async () => {
    writeSettings({ sessions: { installHooks: false } });
    const app = await start();
    const playbook = { description: 'Build it', reports: ['done'], template: 'Build {{ticket.title}}.' };
    const read = async () => (await routeOf(app, '/v1/conversation/page-settings-read')({})).body as { settings: { version: string | null; value: unknown }; sourceKinds: string[]; inUse: Record<string, number> };
    const file = () => JSON.parse(readFileSync(join(temp.home, '.switchboard', 'settings.json'), 'utf8'));

    const first = await read();

    expect(first.settings.value).toEqual({ sessions: { installHooks: false } });
    expect('playbooks' in first).toBe(false);
    expect(first.sourceKinds).toEqual(['github', 'zoho']);
    expect((first as unknown as { sourceLabels: unknown }).sourceLabels).toEqual({ github: 'GitHub', zoho: 'Zoho Desk' });
    expect(first.inUse).toEqual({});
    expect((first as unknown as { configDir: string }).configDir).toBe(join(temp.home, '.switchboard'));

    expect(await routeOf(app, '/v1/conversation/page-settings-check')({ settings: { sessions: { concurrency: 11 } } })).toEqual({ status: 200, body: { issues: [{ path: 'sessions.concurrency', message: 'sessions.concurrency must be a whole number from 1 to 10.', scope: 'file' }] } });
    expect(await routeOf(app, '/v1/conversation/page-settings-check')({ settings: { playbooks: { 'dev:develop': { ...playbook, template: '{{nope}}' } } } })).toEqual({
      status: 200,
      body: { issues: [{ path: 'playbooks.dev:develop.template', message: 'playbooks.dev:develop: Unknown template variable: nope.', scope: 'playbook' }] },
    });
    expect(await routeOf(app, '/v1/conversation/page-settings-check')({ settings: { playbooks: { 'dev:develop': playbook } } })).toEqual({ status: 200, body: { issues: [] } });
    expect(await routeOf(app, '/v1/conversation/page-settings-check')({ settings: { playbooks: { 'dev:develop': { ...playbook, returnOf: ['dev:develop'] } } } })).toEqual({
      status: 200,
      body: { issues: [{ path: 'playbooks.dev:develop.returnOf', message: 'playbooks.dev:develop: returnOf must list other playbook names, not dev:develop.', scope: 'playbook' }] },
    });
    expect(await routeOf(app, '/v1/conversation/page-settings-check')({})).toEqual({ status: 400, body: { error: 'Expected {settings}.', code: 'invalid-input' } });

    const value = { sessions: { installHooks: false, concurrency: 3 }, playbooks: { 'dev:develop': playbook } };

    expect(await routeOf(app, '/v1/conversation/page-settings-save')({ value, version: 'stale' })).toEqual({ status: 409, body: { errors: ['settings.json changed on disk after the editor read it. Discard your changes and open Settings again to load it.'] } });
    expect(await routeOf(app, '/v1/conversation/page-settings-save')({ value: { ...value, playbooks: { 'dev:develop': { ...playbook, reports: ['nope'] } } }, version: first.settings.version })).toMatchObject({ status: 409 });
    expect(file()).toEqual({ sessions: { installHooks: false } });
    expect(await routeOf(app, '/v1/conversation/page-settings-save')({ value, version: first.settings.version })).toEqual({ status: 200, body: { saved: true, version: (await read()).settings.version ?? 'unread' } });
    expect(file()).toEqual(value);
    await until(() => ((app.runtime.snapshot() as { playbooks: { name: string }[] }).playbooks.some((entry) => entry.name === 'dev:develop') ? true : null));

    expect(await routeOf(app, '/v1/conversation/page-settings-save')({ version: null })).toEqual({ status: 400, body: { error: 'Expected {value, version}.', code: 'invalid-input' } });
    expect(await routeOf(app, '/v1/conversation/page-settings-save')({ value: {}, version: null, configDir: 'D:/old' })).toEqual({
      status: 409,
      body: { errors: [`The config folder is now ${join(temp.home, '.switchboard')}, not D:/old. Settings reads it again; make your change there.`] },
    });
    expect(app.routes.find((one) => one.route.path === '/config/delete')).toBeUndefined();
    // The Settings routes are page commands only.
    for (const path of ['/config/read', '/config/check', '/config/save']) {
      expect(app.routes.find((one) => one.route.path === path)).toBeUndefined();
    }
    expect(await routeOf(app, '/v1/conversation/page-settings-save')({ pageKey: 'page-1', opId: 'o', value: {}, version: 'stale' })).toMatchObject({ status: 409 });
  });

  it("answers the page's Settings routes over HTTP with the server's own handlers, for the page that owns its key", async () => {
    writeSettings({ sessions: { installHooks: false } });
    const app = await start();
    let key = '';
    const http = await listenHttp({
      identity: { server: 'switchboard', protocol: 1, version: 't', pid: 1 },
      onShutdown: () => {},
      routes: app.routes,
      page: { ...app.page!, opened: (...args) => (key = app.page!.opened(...args)) },
      conversation: (one, write) => app.conversation!(one, write),
      windowClosed: (one) => app.windowClosed!(one),
    });

    closers.push(() => http.close());

    const link = new URL(JSON.parse((await call(http.port, 'POST', '/page/link', http.token))!.body as string).url);
    const signIn = await fetch(`http://127.0.0.1:${http.port}${link.pathname}${link.search}`, { redirect: 'manual' });
    const cookie = String(signIn.headers.get('set-cookie')).split(';')[0]!;
    const stream = await openStream(http.port, '/v1/conversation/events?page=1', { Cookie: cookie });

    closers.push(() => stream?.close());
    await until(() => (key !== '' ? true : null));

    const post = async (path: string, body: Record<string, unknown>) => {
      const answer = await fetch(`http://127.0.0.1:${http.port}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: `http://127.0.0.1:${http.port}`, Cookie: cookie }, body: JSON.stringify({ pageKey: key, opId: 'o1', ...body }) });

      return declared(app.routes!.find((one) => one.route.path === path)!.route, { status: answer.status, body: (await answer.json()) as Record<string, unknown> });
    };
    const read = await post(SETTINGS_READ.path, {});
    const config = SETTINGS_READ.response.parse(read.body);

    expect(read.status).toBe(200);
    expect(config).toMatchObject({ value: { settings: { value: { sessions: { installHooks: false } } }, configDir: join(temp.home, '.switchboard') } });

    const version = 'value' in config ? config.value.settings.version : null;

    expect(await post(SETTINGS_CHECK.path, { settings: { sessions: { concurrency: 11 } } })).toMatchObject({ status: 200, body: { issues: [{ path: 'sessions.concurrency', scope: 'file' }] } });
    expect(await post(SETTINGS_SAVE.path, { value: { sessions: { installHooks: false, concurrency: 3 } }, version })).toMatchObject({ status: 200, body: { saved: true } });
    expect(JSON.parse(readFileSync(join(temp.home, '.switchboard', 'settings.json'), 'utf8'))).toEqual({ sessions: { installHooks: false, concurrency: 3 } });
    expect(await post(SETTINGS_SAVE.path, { value: {}, version: 'stale' })).toMatchObject({ status: 409, body: { errors: [expect.stringContaining('changed on disk')] } });
  });

  it('does not serve removed voice and display commands', async () => {
    writeSettings({ sessions: { installHooks: false } });
    const app = await start();

    for (const route of ['/v1/conversation/brief-replies', '/v1/conversation/personas', '/v1/conversation/persona', '/v1/conversation/speak-replies', '/v1/conversation/stop-speaking', '/v1/conversation/replay', '/v1/conversation/mic', '/v1/conversation/mic-timing', '/v1/conversation/composer', '/v1/conversation/page-voice-enroll', '/v1/conversation/page-voice-computer']) {
      expect(app.routes.find((one) => one.route.path === route)).toBeUndefined();
    }

    expect(app.routes?.some((one) => one.route.path === SEND.path)).toBe(true);
  });

});
