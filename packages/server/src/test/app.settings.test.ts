import { zohoPlugin } from '@volant/zoho';
import { BUILT_IN_PROVIDERS } from './providers.js';
import { BUILT_IN_CODE_HOSTS, BUILT_IN_PLUGINS } from './sourcePlugins.js';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import type { Exec } from '@volant/claude';
import { IFRAME, SNOOZED } from '@volant/shared/routes/extensionRoutes';
import { SETTINGS_CHECK, SETTINGS_READ, SETTINGS_SAVE } from '@volant/shared/routes/settingsRoutes';
import { Store } from '../db/store.js';
import type { ExtensionRoute } from '@volant/shared/routes/extensionRoutes';
import type { SessionRunner } from '@volant/domain/contract/provider';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServerApp } from '../root.js';
import { windowOf, windowsDir } from '../access/workspaces.js';
import { loadConfig } from '../settings/config.js';
import { postToServer } from '../lifecycle/client.js';
import { call } from '../lifecycle/http.js';
import { listenHttp } from '../routes/http.js';
import { declared } from '../routes/test/declared.js';
import type { Snapshot } from '../read-model/snapshot.js';
import { gitBashRoot, claimBody, reportBody } from '../sessions/report.js';
import { openStream, tempHome, until } from './helpers.js';
import type { ServerApp } from '../lifecycle/serve.js';
import type { Reply } from '../routes/routeHandler.js';
import type { ServiceParts } from '../root.js';
import { useAppHome, notifier, routeOf, toggleSource, temp, closers, noCli, writeSettings, start } from './appFixtures.js';
import { SEND } from '@volant/shared/routes/conversationRoutes';
import { AUTO_START_SET } from '@volant/shared/routes/listHeaderRoutes';
import { LINK_KINDS } from './linkKinds.js';
import { WORK_ACTIONS } from './workActions.js';

useAppHome();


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
          `export default { kind: '${kind}', label: '${kind}', settings: { fields: [], parse: (options) => (typeof options.userId === 'string' ? { value: options, issues: [] } : { value: null, issues: [{ path: 'userId', text: 'must be set.' }] }) }, ` +
          `create: (name) => ({ name, keyOfBranch: () => null, context: async () => ({ context: '' }), poll: async () => ({ tickets: [] }) }) };`,
      );

      return `~/plugins/${name}.mjs`;
    }

    const kinds = async (app: Awaited<ReturnType<typeof createServerApp>>) => ((await routeOf(app, '/v1/conversation/page-settings-read')({})).body as { sourceKinds: string[] }).sourceKinds;
    const settingsError = (app: Awaited<ReturnType<typeof createServerApp>>) => (app.services.snapshot() as { errors: { settings: string | null } }).errors.settings;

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

    it('keeps the plugins in force when the reloaded file is rejected', async () => {
      const forum = writePlugin('forum', 'forum');
      writeSettings({ plugins: [forum], sessions: { installHooks: false }, sources: { forum: { userId: '1' } } });
      const app = await createServerApp({ notifier, contributions: { providers: BUILT_IN_PROVIDERS, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli } });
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
      const app = await createServerApp({ notifier, contributions: { providers: BUILT_IN_PROVIDERS, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli } });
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
      expect((app.services.snapshot() as { sourceStates: { name: string }[] }).sourceStates.map((source) => source.name)).toEqual(['fast']);
    });

    it("applies only the newer file, and logs none of the older one's warnings, when the file changes as an earlier plugin import ends", async () => {
      const slow = writePlugin('slow', 'slow');
      const release = gate('slow');
      const logs: string[] = [];
      const triage = { description: 'Triage', kind: 'triage', template: 'Classify.' };
      writeSettings({ sessions: { installHooks: false } });
      const app = await createServerApp({ notifier, contributions: { providers: BUILT_IN_PROVIDERS, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: (line) => logs.push(line), deps: { exec: noCli } });
      closers.push(() => app.close());
      const frames: string[] = [];
      const sources = () => (app.services.snapshot() as { sourceStates: { name: string }[] }).sourceStates.map((source) => source.name);

      app.conversation!(app.page!.opened(false), (frame) => frames.push(frame));
      writeSettings({ plugins: [slow], sessions: { installHooks: false }, sources: { slow: { userId: '1' } }, playbooks: { 'dev:triage': { ...triage, autoStart: true } } });
      await until(() => (stage('slow') === 'importing' ? true : null));
      // The next file names no plugin; its own reload waits for the watcher's quiet time, so the first one's import ends before it.
      writeSettings({ sessions: { installHooks: false }, playbooks: { 'dev:triage': triage } });
      release();
      await until(() => (stage('slow') === 'imported' ? true : null));
      await until(() => (frames.some((frame) => frame.includes('\nevent: settings-reloaded\n')) ? true : null));
      // A window of a few turns of the event loop shows that no other reload applies.
      await new Promise((done) => setTimeout(done, 400));

      expect(frames.filter((frame) => frame.includes('\nevent: settings-reloaded\n'))).toHaveLength(1);
      expect(await kinds(app)).toEqual(['github', 'zoho']);
      expect(sources()).toEqual([]);
      expect(logs.filter((line) => line.startsWith('settings: '))).toEqual([]);
    });

    it('checks a save against the sources that are on once the draft plugin has imported', async () => {
      const slow = writePlugin('slow', 'slow');
      const release = gate('slow');
      writeSettings({ sessions: { installHooks: false }, sources: { zoho: { orgId: '1' } } });
      const app = await createServerApp({ notifier, contributions: { providers: BUILT_IN_PROVIDERS, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli } });
      closers.push(() => app.close());
      const version = ((await routeOf(app, '/v1/conversation/page-settings-read')({})).body as { settings: { version: string } }).settings.version;

      const saving = routeOf(app, '/v1/conversation/page-settings-save')({ value: { plugins: [slow], sessions: { installHooks: false }, sources: { zoho: { orgId: '1' } } }, version });
      await until(() => (stage('slow') === 'importing' ? true : null));
      expect(await toggleSource(app, { name: 'zoho', enabled: true })).toEqual({ status: 200, body: { done: true } });
      release();

      expect(await saving).toMatchObject({ status: 409, body: { errors: [expect.stringMatching(/^sources\.zoho\./)] } });
    });
  });

  it('reads, reloads and writes settings and playbooks in a configDir outside the Volant Code folder', async () => {
    const configDir = join(temp.home, 'repo', 'volant');
    mkdirSync(configDir, { recursive: true });
    writeFileSync(join(configDir, 'settings.json'), JSON.stringify({ sessions: { installHooks: false }, sources: { zoho: { repoRoot: 'D:/support', orgId: '1' } } }));
    writeSettings({ sessions: { installHooks: false } });
    const app = await createServerApp({ notifier, contributions: { providers: BUILT_IN_PROVIDERS, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, configDir, log: () => {}, deps: { exec: noCli } });
    closers.push(() => app.close());

    expect((app.services.snapshot() as { sourceStates: unknown }).sourceStates).toEqual([{ name: 'zoho', kind: 'zoho', label: 'Zoho Desk', icon: zohoPlugin.icon, enabled: false }]);
    expect((app.services.snapshot() as { configDir: string }).configDir).toBe(configDir);

    writeFileSync(
      join(configDir, 'settings.json'),
      JSON.stringify({ sessions: { installHooks: false }, sources: { zoho: { repoRoot: 'D:/support', orgId: '1' } }, playbooks: { 'dev:develop': { description: 'Build it', template: 'Build.' } } }),
    );
    await until(() => ((app.services.snapshot() as { playbooks: unknown[] }).playbooks.length === 1 ? true : null));

    expect(await toggleSource(app, { name: 'zoho', kind: 'zoho', enabled: true })).toEqual({ status: 200, body: { done: true } });
    expect((app.services.snapshot() as { sourceStates: unknown }).sourceStates).toEqual([{ name: 'zoho', kind: 'zoho', label: 'Zoho Desk', icon: zohoPlugin.icon, enabled: true }]);
    expect(JSON.parse(readFileSync(join(temp.home, '.volant', 'settings.json'), 'utf8'))).toEqual({ sessions: { installHooks: false } });
  });

  it('writes the list header auto-start switch to sessions.autoStart in settings.json, keeping its other keys, and puts it in force', async () => {
    writeSettings({ sessions: { installHooks: false }, triage: { concurrency: 1 } });
    const app = await start();
    const autoStart = () => (app.services.snapshot() as Snapshot).autoStart;
    const file = () => JSON.parse(readFileSync(join(temp.home, '.volant', 'settings.json'), 'utf8'));

    expect(autoStart()).toBe(true);
    expect(await routeOf(app, AUTO_START_SET.path)({ enabled: false })).toEqual({ status: 200, body: { done: true } });
    expect(file()).toEqual({ sessions: { installHooks: false, autoStart: false }, triage: { concurrency: 1 } });
    await until(() => (autoStart() === false ? true : null));

    expect(await routeOf(app, AUTO_START_SET.path)({ enabled: true })).toEqual({ status: 200, body: { done: true } });
    await until(() => (autoStart() ? true : null));
  });

  it('refuses the auto-start switch while settings.json cannot be saved, and leaves the file as it was', async () => {
    writeSettings({ sessions: { installHooks: false } });
    const app = await start();
    const text = '{ "sessions": { "installHooks": false, "concurrency": 99 } }';

    writeSettings(text);
    expect(await routeOf(app, AUTO_START_SET.path)({ enabled: false })).toEqual({ status: 409, body: { error: 'sessions.concurrency must be a whole number from 1 to 10.' } });
    writeSettings('{ "sessions": ');
    expect(await routeOf(app, AUTO_START_SET.path)({ enabled: false })).toEqual({ status: 409, body: { error: expect.stringMatching(/^settings\.json is not valid JSON: /) } });
    writeSettings('[]');
    expect(await routeOf(app, AUTO_START_SET.path)({ enabled: false })).toEqual({ status: 409, body: { error: 'settings.json must contain an object.' } });
    expect(readFileSync(join(temp.home, '.volant', 'settings.json'), 'utf8')).toBe('[]');
    writeSettings({ sessions: 'off' });
    expect(await routeOf(app, AUTO_START_SET.path)({ enabled: false })).toEqual({ status: 409, body: { error: 'sessions must be an object in settings.json.' } });
    expect(readFileSync(join(temp.home, '.volant', 'settings.json'), 'utf8')).toBe('{"sessions":"off"}');
  });

  it('lists the URLs of tickets snoozed now, leaving out woken, unsnoozed and URL-less tickets', async () => {
    writeSettings({ sessions: { installHooks: false } });
    const store = Store.open(join(temp.home, '.volant', 'volant.db'));
    const ticket = (sourceKey: string, url: string, snoozed: boolean, snoozedUntil: number | null) =>
      store.work.insertTicket({ source: 'github', sourceKey, ref: `#${sourceKey}`, repo: '', sourceId: null, title: 't', url, assigned: true, pool: false, snoozed, snoozedUntil, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '' });

    ticket('1', 'https://github.com/o/r/issues/1', true, null);
    ticket('2', 'https://github.com/o/r/issues/2', true, 2000);
    ticket('3', 'https://github.com/o/r/issues/3', true, 1000);
    ticket('4', 'https://github.com/o/r/issues/4', false, null);
    ticket('5', '', true, null);
    store.close();

    const app = await createServerApp({ notifier, contributions: { providers: BUILT_IN_PROVIDERS, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli, now: () => 1000 } });
    closers.push(() => app.close());

    expect(await extension(app, SNOOZED)).toEqual({ status: 200, body: { urls: ['https://github.com/o/r/issues/1', 'https://github.com/o/r/issues/2'] } });
  });

  it("answers the iframe check with web.iframeBrowser, naming the page's origins only on the extension port", async () => {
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

  it("sends a page's views the web settings in its hello, and again as settings to an open stream when they change", async () => {
    writeSettings({ sessions: { installHooks: false }, web: { foldReplyDetails: true } });
    const app = await start();
    const frames: Array<{ type: string; [field: string]: unknown }> = [];

    app.conversation!(app.page!.opened(false), (frame) => frames.push(JSON.parse(/^data: (.*)$/m.exec(frame)![1]!) as { type: string }));
    expect(frames[0]).toMatchObject({ type: 'hello', settings: { foldReplyDetails: true } });
    writeSettings({ sessions: { installHooks: false }, web: { foldReplyDetails: false } });
    await until(() => (frames.some((frame) => frame.type === 'settings') ? true : null));
    expect(frames.find((frame) => frame.type === 'settings')).toMatchObject({ settings: { foldReplyDetails: false } });
  });

  it('reads, checks and saves settings.json with its playbooks for the Settings window, refusing a stale version', async () => {
    writeSettings({ sessions: { installHooks: false } });
    const app = await start();
    const playbook = { description: 'Build it', reports: ['done'], template: 'Build {{ticket.title}}.' };
    const read = async () => (await routeOf(app, '/v1/conversation/page-settings-read')({})).body as { settings: { version: string | null; value: unknown }; sourceKinds: string[]; inUse: Record<string, number> };
    const file = () => JSON.parse(readFileSync(join(temp.home, '.volant', 'settings.json'), 'utf8'));

    const first = await read();

    expect(first.settings.value).toEqual({ sessions: { installHooks: false } });
    expect('playbooks' in first).toBe(false);
    expect(first.sourceKinds).toEqual(['github', 'zoho']);
    expect((first as unknown as { sourceLabels: unknown }).sourceLabels).toEqual({ github: 'GitHub', zoho: 'Zoho Desk' });
    expect(first.inUse).toEqual({});
    expect((first as unknown as { configDir: string }).configDir).toBe(join(temp.home, '.volant'));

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
    await until(() => ((app.services.snapshot() as { playbooks: { name: string }[] }).playbooks.some((entry) => entry.name === 'dev:develop') ? true : null));

    expect(await routeOf(app, '/v1/conversation/page-settings-save')({ version: null })).toEqual({ status: 400, body: { error: 'Expected {value, version}.', code: 'invalid-input' } });
    expect(await routeOf(app, '/v1/conversation/page-settings-save')({ value: {}, version: null, configDir: 'D:/old' })).toEqual({
      status: 409,
      body: { errors: [`The config folder is now ${join(temp.home, '.volant')}, not D:/old. Settings reads it again; make your change there.`] },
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
      identity: { server: 'volant', protocol: 1, version: 't', pid: 1 },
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
    expect(config).toMatchObject({ value: { settings: { value: { sessions: { installHooks: false } } }, configDir: join(temp.home, '.volant') } });

    const version = 'value' in config ? config.value.settings.version : null;

    expect(await post(SETTINGS_CHECK.path, { settings: { sessions: { concurrency: 11 } } })).toMatchObject({ status: 200, body: { issues: [{ path: 'sessions.concurrency', scope: 'file' }] } });
    expect(await post(SETTINGS_SAVE.path, { value: { sessions: { installHooks: false, concurrency: 3 } }, version })).toMatchObject({ status: 200, body: { saved: true } });
    expect(JSON.parse(readFileSync(join(temp.home, '.volant', 'settings.json'), 'utf8'))).toEqual({ sessions: { installHooks: false, concurrency: 3 } });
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

  it('filters remote SETTINGS_READ, refuses disallowed keys on remote check/save, never resolves remote plugins, and preserves local-only keys when saving {}', async () => {
    // Include valid local-only keys plus extra/unknown keys on disk to prove read filters them out and check/save never leak or erase them.
    writeSettings({
      sessions: { installHooks: false, nodePath: 'node', concurrency: 2 },
      alerts: { needsYouSound: true },
      web: { port: 47616, tailscale: false, iframeBrowser: false, bind: '127.0.0.1' },
      hooks: { preStart: 'echo hi' },
      remote: { secret: 'local-only' },
      extra: 'keep-local',
    });
    const app = await start();
    const readRoute = app.routes.find((one) => one.route.path === SETTINGS_READ.path)!;
    const checkRoute = app.routes.find((one) => one.route.path === SETTINGS_CHECK.path)!;
    const saveRoute = app.routes.find((one) => one.route.path === SETTINGS_SAVE.path)!;

    // 1. Remote SETTINGS_READ omits hooks, remote, plugins, web.bind, web.port, web.tailscale, sessions.nodePath, sessions.installHooks, and unknown keys.
    const remoteRead = await readRoute.answer({}, { key: 'page-2', remote: true });

    expect(remoteRead.status).toBe(200);
    expect((remoteRead.body as { settings: { value: unknown } }).settings.value).toEqual({
      sessions: { concurrency: 2 },
      alerts: { needsYouSound: true },
      web: { iframeBrowser: false },
    });

    // Local SETTINGS_READ still returns the full file.
    const localRead = await readRoute.answer({}, { key: 'page-1', remote: false });

    expect((localRead.body as { settings: { value: Record<string, unknown> } }).settings.value).toMatchObject({
      hooks: { preStart: 'echo hi' },
      remote: { secret: 'local-only' },
      extra: 'keep-local',
    });

    // 2. Remote SETTINGS_CHECK refuses any non-allowlisted key (including plugins, hooks, remote, web.bind, web.port, web.tailscale, sessions.nodePath, sessions.installHooks, unknown keys, or non-object scoped sections) with 403 local-only.
    const disallowedDrafts: unknown[] = [
      { plugins: ['/tmp/evil-plugin.mjs'] },
      { hooks: { preStart: 'pwn' } },
      { remote: { secret: 'x' } },
      { unknownKey: true },
      { web: { port: 1234 } },
      { web: { bind: '0.0.0.0' } },
      { web: { tailscale: true } },
      { web: 'not-an-object' },
      { sessions: { installHooks: true } },
      { sessions: { nodePath: '/custom/node' } },
      { sessions: 'not-an-object' },
    ];

    for (const settings of disallowedDrafts) {
      expect(await checkRoute.answer({ settings }, { key: 'page-2', remote: true })).toEqual({
        status: 403,
        body: { error: 'Do this from the page on the computer that runs Volant Code.', code: 'local-only' },
      });
    }

    // 3. Remote SETTINGS_SAVE preserves all local-only keys on disk even when saving `{}` or editing allowed keys.
    // Use a valid settings file with local-only keys (port, tailscale, nodePath, installHooks) so saveSettings writes it cleanly.
    writeSettings({
      sessions: { installHooks: false, nodePath: 'node', concurrency: 2 },
      alerts: { needsYouSound: true },
      web: { port: 47616, tailscale: false, iframeBrowser: false },
    });
    const readClean = await readRoute.answer({}, { key: 'page-2', remote: true });
    const version1 = (readClean.body as { settings: { version: string } }).settings.version;

    // Allowed remote check succeeds on an allowlisted draft.
    expect(await checkRoute.answer({ settings: { sessions: { concurrency: 4 }, web: { iframeBrowser: true } } }, { key: 'page-2', remote: true })).toEqual({
      status: 200,
      body: { issues: [] },
    });

    // Allowed remote save updates only allowlisted keys while preserving local-only keys on disk.
    const saved1 = await saveRoute.answer(
      { value: { sessions: { concurrency: 4 }, web: { iframeBrowser: true } }, version: version1 },
      { key: 'page-2', remote: true },
    );

    expect(saved1).toMatchObject({ status: 200, body: { saved: true } });
    expect(JSON.parse(readFileSync(join(temp.home, '.volant', 'settings.json'), 'utf8'))).toEqual({
      sessions: { installHooks: false, nodePath: 'node', concurrency: 4 },
      web: { port: 47616, tailscale: false, iframeBrowser: true },
    });

    // Saving `{}` from a paired device preserves every local-only key (never erases web.port, web.tailscale, sessions.nodePath, sessions.installHooks).
    const version2 = (saved1.body as { version: string }).version;
    const savedEmpty = await saveRoute.answer({ value: {}, version: version2 }, { key: 'page-2', remote: true });

    expect(savedEmpty).toMatchObject({ status: 200, body: { saved: true } });
    expect(JSON.parse(readFileSync(join(temp.home, '.volant', 'settings.json'), 'utf8'))).toEqual({
      sessions: { installHooks: false, nodePath: 'node' },
      web: { port: 47616, tailscale: false },
    });

    // Remote save with any disallowed key is refused with 403 local-only.
    const version3 = (savedEmpty.body as { version: string }).version;

    for (const value of disallowedDrafts) {
      expect(await saveRoute.answer({ value, version: version3 }, { key: 'page-2', remote: true })).toEqual({
        status: 403,
        body: { error: 'Do this from the page on the computer that runs Volant Code.', code: 'local-only' },
      });
    }
  });
});
