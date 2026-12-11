import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ConfigService } from '../configService.js';
import type { ConfigServiceDeps } from '../configService.js';
import { PluginRegistry } from '../../sources/plugins.js';
import { BUILT_IN_PROVIDERS } from '../../test/providers.js';
import { BUILT_IN_PLUGINS } from '../../test/sourcePlugins.js';
import { tempHome } from '../../test/helpers.js';

const GITHUB = { repo: 'acme/app', logins: ['me'], project: { owner: 'acme', number: 1 } };
const OLD = {
  sources: { github: { ...GITHUB, repoRoot: 'D:/git/{name}' }, zoho: { orgId: '1', agentId: '2', repoRoot: '~/support' }, adhoc: { repoRoot: 'D:/scratch' } },
  schedules: { nightly: { playbook: 'ops:clean', repoRoot: 'D:/scratch', every: 'day', at: '09:00' } },
  playbooks: { 'ops:clean': { description: 'Clean up', template: 'Clean.' } },
};

let temp: ReturnType<typeof tempHome>;
let dir: string;
let logs: string[];
const services: ConfigService[] = [];

beforeEach(() => {
  temp = tempHome();
  dir = join(temp.home, '.volant');
  mkdirSync(dir, { recursive: true });
  logs = [];
});

afterEach(() => {
  for (const service of services.splice(0)) {
    service.stop();
  }
  temp.remove();
});

const file = () => readFileSync(join(dir, 'settings.json'), 'utf8');

/** A ConfigService over the temp folder, whose `~` is `D:/home` and whose github source has tickets in acme/app and acme/web. */
async function open(deps: Partial<Omit<ConfigServiceDeps, 'plugins'>> = {}): Promise<ConfigService> {
  const service = await ConfigService.open({
    configDir: dir,
    providers: BUILT_IN_PROVIDERS,
    plugins: new PluginRegistry(temp.home, undefined, BUILT_IN_PLUGINS),
    recorded: () => ({}),
    stored: () => ({ github: ['acme/web'] }),
    log: (line) => logs.push(line),
    home: 'D:/home',
    ...deps,
  });

  services.push(service);
  return service;
}

describe('ConfigService moving repo roots', () => {
  it('rewrites settings.json once at start with its repo roots in repos, logging each move, and loads the moved settings', async () => {
    writeFileSync(join(dir, 'settings.json'), JSON.stringify(OLD));
    const config = (await open()).current();

    expect(JSON.parse(file())).toEqual({
      sources: { github: GITHUB, zoho: { orgId: '1', agentId: '2', repository: 'support' } },
      schedules: { nightly: { playbook: 'ops:clean', every: 'day', at: '09:00', repo: 'scratch' } },
      playbooks: OLD.playbooks,
      repos: [
        { name: 'acme/app', folder: 'D:/git/app' },
        { name: 'acme/web', folder: 'D:/git/web' },
        { name: 'support', folder: 'D:/home/support' },
        { name: 'scratch', folder: 'D:/scratch' },
      ],
    });
    expect(config).toMatchObject({ settingsError: null, repoMove: { written: true }, settings: { sources: { zoho: { repository: 'support' } }, schedules: { nightly: { repo: 'scratch' } } } });
    expect(logs.filter((line) => line.includes('moved') || line.includes('dropped'))).toEqual([
      'settings: settings.json: moved sources.github.repoRoot D:/git/{name} to repos acme/app, acme/web.',
      'settings: settings.json: moved sources.zoho.repoRoot ~/support to repos support.',
      'settings: settings.json: moved sources.adhoc.repoRoot D:/scratch to repos scratch.',
      'settings: settings.json: moved schedules.nightly.repoRoot D:/scratch to repos scratch.',
    ]);
    // None of the folders holds a checkout, which warns and loads.
    expect(config.settingsWarnings).toContain("repos[0].folder: D:/git/app is not a git checkout's top folder.");
  });

  it('leaves a file it cannot move as it was, and says why', async () => {
    const text = JSON.stringify({ ...OLD, sources: { zoho: { orgId: '1', agentId: '2', repoRoot: 'support' } } }, null, 4);
    writeFileSync(join(dir, 'settings.json'), text);
    const config = (await open()).current();

    expect(file()).toBe(text);
    expect(config.settingsError).toBe('Repo roots were not moved to Settings › Repositories: sources.zoho.repoRoot is not an absolute path; set it to one, then restart.');
  });

  it("imports the plugins a file with repo roots names, and lists a plugin source's folder under the repository its kind describes", async () => {
    mkdirSync(join(temp.home, 'plugins'));
    writeFileSync(
      join(temp.home, 'plugins', 'board.mjs'),
      `export default { kind: 'board', label: 'Board', settings: { fields: [], parse: (options) => ({ value: options, issues: [] }) }, ` +
        `describe: (options) => ({ defaultRepository: { repository: options.defaultRepository, setting: 'defaultRepository' }, labels: [], claims: [] }), ` +
        `create: (name) => ({ name, context: async () => ({ context: '' }), poll: async () => ({ tickets: [] }) }) };`,
    );
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ plugins: ['~/plugins/board.mjs'], sources: { board: { defaultRepository: 'acme/app', repoRoot: 'D:/git/app' } } }));
    const config = (await open()).current();

    expect(JSON.parse(file())).toEqual({ plugins: ['~/plugins/board.mjs'], sources: { board: { defaultRepository: 'acme/app' } }, repos: [{ name: 'acme/app', folder: 'D:/git/app' }] });
    expect(config).toMatchObject({ settingsError: null, repoMove: { written: true } });
  });

  it('refuses to move beside a repos entry without a name and a folder, leaving the file as it was', async () => {
    const text = JSON.stringify({ repos: [{ name: 'kept-but-incomplete' }], sources: { adhoc: { repoRoot: 'D:/scratch' } } });
    writeFileSync(join(dir, 'settings.json'), text);
    const config = (await open()).current();

    expect(file()).toBe(text);
    expect(config.settingsError).toBe('Repo roots were not moved to Settings › Repositories: repos[0] must have a name and a folder.');
  });

  it('loads at start the text the file holds once its plugins are imported, moving that one', async () => {
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ sources: { adhoc: { repoRoot: 'D:/before' } } }));
    const plugins = new PluginRegistry(temp.home, undefined, BUILT_IN_PLUGINS);
    const use = plugins.use.bind(plugins);
    let edits = 0;

    // The file changes while the first import runs.
    plugins.use = async (paths) => {
      if (edits++ === 0) {
        writeFileSync(join(dir, 'settings.json'), JSON.stringify({ sources: { adhoc: { repoRoot: 'D:/after' } } }));
      }

      return use(paths);
    };

    const service = await ConfigService.open({ configDir: dir, providers: BUILT_IN_PROVIDERS, plugins, recorded: () => ({}), stored: () => ({}), log: (line) => logs.push(line), home: 'D:/home' });

    services.push(service);
    expect(edits).toBe(2);
    expect(JSON.parse(file())).toEqual({ sources: {}, repos: [{ name: 'after', folder: 'D:/after' }] });
    expect(service.current().settings.repos).toEqual([{ name: 'after', folder: 'D:/after' }]);
  });

  it('loads the moved settings and says the file was not rewritten when the write fails', async () => {
    const text = JSON.stringify(OLD);
    writeFileSync(join(dir, 'settings.json'), text);
    const config = (
      await open({
        write: () => {
          throw new Error('EPERM: operation not permitted');
        },
      })
    ).current();

    expect(file()).toBe(text);
    expect(config).toMatchObject({ settingsError: null, repoMove: { unwritten: 'settings.json could not be rewritten: EPERM: operation not permitted' }, settings: { repos: [{ name: 'acme/app' }, { name: 'acme/web' }, { name: 'support' }, { name: 'scratch' }] } });
  });

  it('moves a repo root a reload finds, once, and keeps saying so after the reload its own write causes', async () => {
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ sources: { github: GITHUB } }));
    const service = await open();
    const reloads: unknown[] = [];

    service.onReload((config) => reloads.push(config.repoMove));
    service.start();
    expect(service.current().repoMove).toBeUndefined();

    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ sources: { github: { ...GITHUB, repoRoot: 'D:/git/app' } } }));
    await vi.waitFor(() => expect(JSON.parse(file())).toEqual({ sources: { github: GITHUB }, repos: [{ name: 'acme/app', folder: 'D:/git/app' }] }), { timeout: 5000 });
    await vi.waitFor(() => expect(reloads.length).toBeGreaterThanOrEqual(2), { timeout: 5000 });

    expect(service.current()).toMatchObject({ settingsError: null, repoMove: { written: true }, settings: { repos: [{ name: 'acme/app', folder: 'D:/git/app' }] } });
    expect(logs.filter((line) => line.includes('moved'))).toEqual(['settings: settings.json: moved sources.github.repoRoot D:/git/app to repos acme/app.']);
  });
});

describe("ConfigService moving the background's Dim and Blur", () => {
  it("rewrites settings.json once at start with the one background's Dim and Blur as the dark scheme's, logging it, without the repo bell", async () => {
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ web: { messageTimes: true, background: { dim: 40, blur: 12 } } }));
    const service = await open();

    expect(JSON.parse(file())).toEqual({ web: { messageTimes: true, background: { dark: { dim: 40, blur: 12 } } } });
    expect(service.current()).toMatchObject({ settingsError: null, settings: { web: { background: { light: { dim: 60, blur: 24 }, dark: { dim: 40, blur: 12 } } } } });
    expect(service.current().repoMove).toBeUndefined();
    expect(logs.filter((line) => line.includes('moved') || line.includes('dropped'))).toEqual(['settings: settings.json: moved web.background.dim to web.background.dark.dim.', 'settings: settings.json: moved web.background.blur to web.background.dark.blur.']);

    // The moved file holds nothing more to move.
    const text = file();

    await open();
    expect(file()).toBe(text);
  });

  it("keeps a dark scheme's own Dim over the one from before the schemes, and moves both old keys with repo roots in one write", async () => {
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ sources: { github: { ...GITHUB, repoRoot: 'D:/git/app' } }, web: { background: { dim: 40, dark: { dim: 70 } } } }));
    const config = (await open()).current();

    expect(JSON.parse(file())).toEqual({ sources: { github: GITHUB }, web: { background: { dark: { dim: 70 } } }, repos: [{ name: 'acme/app', folder: 'D:/git/app' }] });
    expect(config).toMatchObject({ settingsError: null, repoMove: { written: true }, settings: { web: { background: { dark: { dim: 70, blur: 24 } } } } });
    expect(logs).toContain('settings: settings.json: dropped web.background.dim, since web.background.dark.dim is set.');
  });

  it("imports the plugins a file with the background's old Dim and Blur names, before moving them", async () => {
    mkdirSync(join(temp.home, 'plugins'));
    writeFileSync(
      join(temp.home, 'plugins', 'board.mjs'),
      `globalThis.boardImports = (globalThis.boardImports ?? 0) + 1; export default { kind: 'board', label: 'Board', settings: { fields: [], parse: (options) => ({ value: options, issues: [] }) }, ` +
        `describe: () => ({ defaultRepository: null, labels: [], claims: [] }), create: (name) => ({ name, context: async () => ({ context: '' }), poll: async () => ({ tickets: [] }) }) };`,
    );
    // The plugin counts its imports, so the test sees that it was imported at start, not only named.
    (globalThis as { boardImports?: number }).boardImports = 0;
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ plugins: ['~/plugins/board.mjs'], sources: { board: {} }, web: { background: { dim: 40 } } }));
    const config = (await open()).current();

    expect(JSON.parse(file())).toEqual({ plugins: ['~/plugins/board.mjs'], sources: { board: {} }, web: { background: { dark: { dim: 40 } } } });
    expect(config).toMatchObject({ settingsError: null, settings: { sources: { board: { kind: 'board' } } } });
    expect((globalThis as { boardImports?: number }).boardImports).toBe(1);
  });

  it('leaves a file that would not load once moved as it was, and its parse says why', async () => {
    const text = JSON.stringify({ sessions: { concurrency: 'many' }, web: { background: { dim: 40 } } });

    writeFileSync(join(dir, 'settings.json'), text);
    const config = (await open()).current();

    expect(file()).toBe(text);
    expect(config.settingsError).toContain('sessions.concurrency');
  });
});
