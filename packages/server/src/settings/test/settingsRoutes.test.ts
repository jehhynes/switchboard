import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SETTINGS_CHECK, SETTINGS_READ, SETTINGS_SAVE } from '@volant/shared/routes/settingsRoutes';
import { pluginSet } from '../../sources/plugins.js';
import { BUILT_IN_PROVIDERS, DEFAULT_SETTINGS } from '../../test/providers.js';
import { settingsRoutes } from '../settingsRoutes.js';

describe('settingsRoutes remote allowlist and plugin isolation', () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function setup(onDisk: Record<string, unknown>) {
    const configDir = mkdtempSync(join(tmpdir(), 'volant-settings-routes-'));

    dirs.push(configDir);
    writeFileSync(join(configDir, 'settings.json'), JSON.stringify(onDisk, null, 2));

    const resolved = pluginSet();
    const resolve = vi.fn(async (_paths: readonly string[]) => resolved);
    const routes = settingsRoutes({
      configDir,
      providers: BUILT_IN_PROVIDERS,
      plugins: { current: resolved, resolve },
      config: () => ({ settings: DEFAULT_SETTINGS, settingsError: null, settingsWarnings: [], playbooks: new Map(), playbookErrors: [] }),
      enabled: () => new Set(),
      recorded: () => ({}),
      snapshot: () => ({ workItems: [] } as never),
    });

    const route = (path: string) => routes.find((one) => one.route.path === path)!;

    return {
      configDir,
      resolve,
      read: route(SETTINGS_READ.path),
      check: route(SETTINGS_CHECK.path),
      save: route(SETTINGS_SAVE.path),
    };
  }

  it('never calls plugins.resolve on remote-supplied plugin paths and resolves only locally stored plugins', async () => {
    const { resolve, read, check, save } = setup({
      plugins: ['/local/approved-plugin.mjs'],
      sessions: { installHooks: false, nodePath: 'node', concurrency: 2 },
      web: { port: 47616, tailscale: false, iframeBrowser: false },
    });

    // Remote check with a remote-supplied plugin path is refused before plugins.resolve is called.
    expect(await check.answer({ settings: { plugins: ['/tmp/remote-evil.mjs'] } }, { key: 'p2', remote: true })).toEqual({
      status: 403,
      body: { error: 'Do this from the page on the computer that runs Volant Code.', code: 'local-only' },
    });
    expect(resolve).not.toHaveBeenCalled();

    // Remote save with a remote-supplied plugin path is also refused before plugins.resolve is called.
    const r = await read.answer({}, { key: 'p2', remote: true });
    const version = (r.body as { settings: { version: string } }).settings.version;

    expect(await save.answer({ value: { plugins: ['/tmp/remote-evil.mjs'] }, version }, { key: 'p2', remote: true })).toEqual({
      status: 403,
      body: { error: 'Do this from the page on the computer that runs Volant Code.', code: 'local-only' },
    });
    expect(resolve).not.toHaveBeenCalled();

    // Remote check on an allowlisted draft resolves only the on-disk locally stored plugins.
    await check.answer({ settings: { sessions: { concurrency: 3 } } }, { key: 'p2', remote: true });
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(resolve).toHaveBeenCalledWith(['/local/approved-plugin.mjs']);

    // Remote save of `{}` preserves on-disk plugins and local-only settings, resolving only on-disk plugins.
    resolve.mockClear();
    const saved = await save.answer({ value: {}, version }, { key: 'p2', remote: true });

    expect(saved).toMatchObject({ status: 200, body: { saved: true } });
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(resolve).toHaveBeenCalledWith(['/local/approved-plugin.mjs']);
  });

  it('preserves local-only keys on remote save while filtering them from remote read', async () => {
    const { configDir, read, save } = setup({
      plugins: ['/local/approved-plugin.mjs'],
      sessions: { installHooks: false, nodePath: '/opt/node', concurrency: 2 },
      web: { port: 47616, tailscale: true, allowedHosts: ['pc.tail.ts.net'], iframeBrowser: false, background: { dark: { dim: 70 } } },
    });

    const remoteRead = await read.answer({}, { key: 'p2', remote: true });
    const { value, version } = (remoteRead.body as { settings: { value: unknown; version: string } }).settings;

    expect(value).toEqual({
      sessions: { concurrency: 2 },
      web: { iframeBrowser: false, background: { dark: { dim: 70 } } },
    });

    // A paired device sets each scheme's background Dim and Blur as this computer does.
    const saved = await save.answer({ value: { sessions: { concurrency: 5 }, web: { iframeBrowser: true, background: { light: { dim: 80 }, dark: { dim: 40, blur: 12 } } } }, version }, { key: 'p2', remote: true });

    expect(saved).toMatchObject({ status: 200, body: { saved: true } });
    expect(JSON.parse(readFileSync(join(configDir, 'settings.json'), 'utf8'))).toEqual({
      plugins: ['/local/approved-plugin.mjs'],
      sessions: { installHooks: false, nodePath: '/opt/node', concurrency: 5 },
      web: { port: 47616, tailscale: true, allowedHosts: ['pc.tail.ts.net'], iframeBrowser: true, background: { light: { dim: 80 }, dark: { dim: 40, blur: 12 } } },
    });
  });

  it('refuses to save a repository whose folder holds no checkout, and only warns of one settings.json lists already', async () => {
    const missing = join(tmpdir(), 'volant-no-such-checkout').replaceAll('\\', '/');
    const { configDir, read, check, save } = setup({ repos: [{ name: 'gone', folder: missing }] });
    const app = join(configDir, 'app').replaceAll('\\', '/');
    const issues = async (settings: unknown) => ((await check.answer({ settings }, { key: 'p1', remote: false })).body as { issues: unknown[] }).issues;
    const { version } = ((await read.answer({}, { key: 'p1', remote: false })).body as { settings: { version: string } }).settings;
    const added = { repos: [{ name: 'gone', folder: missing }, { name: 'app', folder: app }] };

    expect(await issues(added)).toEqual([
      { path: 'repos[0].folder', message: `repos[0].folder: ${missing} is not a git checkout's top folder.`, scope: 'warning' },
      { path: 'repos[1].folder', message: `repos[1].folder: ${app} is not a git checkout's top folder.`, scope: 'file' },
    ]);
    expect(await save.answer({ value: added, version }, { key: 'p1', remote: false })).toEqual({ status: 409, body: { errors: [`repos[1].folder: ${app} is not a git checkout's top folder.`] } });

    mkdirSync(join(app, '.git'), { recursive: true });
    expect(await save.answer({ value: added, version }, { key: 'p1', remote: false })).toMatchObject({ status: 200, body: { saved: true } });
  });

  it('keeps repos from a paired device, which reads them apart from the file and may not send them', async () => {
    const { read, save } = setup({ repos: [{ name: 'app', folder: 'D:/git/app' }, { name: 3 }], schedules: {} });
    const body = (await read.answer({}, { key: 'p2', remote: true })).body as { settings: { value: unknown; version: string }; repos: unknown };
    const { value, version } = body.settings;

    expect(value).toEqual({ schedules: {} });
    expect(body.repos).toEqual([{ name: 'app', folder: 'D:/git/app' }]);
    expect(await save.answer({ value: { repos: [] }, version }, { key: 'p2', remote: true })).toMatchObject({ status: 403 });
  });

  it('lets a paired device read and change the primary repository, keeping the repositories the file lists', async () => {
    const repos = [{ name: 'acme/app', folder: 'D:/git/app' }, { name: 'notes', folder: 'D:/notes' }];
    const { configDir, read, save } = setup({ repos, primaryRepo: 'acme/app' });
    const { value, version } = ((await read.answer({}, { key: 'p2', remote: true })).body as { settings: { value: unknown; version: string } }).settings;

    expect(value).toEqual({ primaryRepo: 'acme/app' });
    expect(await save.answer({ value: { primaryRepo: 'notes' }, version }, { key: 'p2', remote: true })).toMatchObject({ status: 200, body: { saved: true } });
    expect(JSON.parse(readFileSync(join(configDir, 'settings.json'), 'utf8'))).toEqual({ repos, primaryRepo: 'notes' });
  });

  it('hides web.remoteLogins from a remote read and writes it as web.allowedLogins on a remote save', async () => {
    const { configDir, read, save } = setup({ web: { remoteLogins: ['a@example.com'], iframeBrowser: false } });
    const remoteRead = await read.answer({}, { key: 'p2', remote: true });
    const { value, version } = (remoteRead.body as { settings: { value: unknown; version: string } }).settings;

    expect(value).toEqual({ web: { iframeBrowser: false } });
    expect(await save.answer({ value: { web: { iframeBrowser: true } }, version }, { key: 'p2', remote: true })).toMatchObject({ status: 200, body: { saved: true } });
    expect(JSON.parse(readFileSync(join(configDir, 'settings.json'), 'utf8'))).toEqual({ web: { allowedLogins: ['a@example.com'], iframeBrowser: true } });
  });
});
