import { BUILT_IN_PLUGINS, TEST_PLUGINS } from '../../test/sourcePlugins.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkSettings, fileVersion, loadConfig, readSettingsFile, saveSettings, sourceIssues } from '../config.js';
import { pluginSet } from '../../sources/plugins.js';
import { BUILT_IN_PROVIDERS } from '../../test/providers.js';
import type { SourcePlugin } from '@volant/domain/contract/source';
import { tempHome } from '../../test/helpers.js';

let temp: ReturnType<typeof tempHome>;

beforeEach(() => {
  temp = tempHome();
});

afterEach(() => {
  temp.remove();
});

const configDir = () => join(temp.home, '.volant');
const settingsFile = () => join(temp.home, '.volant', 'settings.json');

function write(path: string, text: string): void {
  mkdirSync(join(path, '..'), { recursive: true });
  writeFileSync(path, text);
}

/** A plugin module's export, which checks one key. */
const FORUM: SourcePlugin = {
  kind: 'forum',
  label: 'Forum',
  settings: {
    fields: [{ key: 'userId', label: 'User ID', type: 'text' }],
    parse: (options) => (typeof options['userId'] === 'string' ? { value: options, issues: [] } : { value: null, issues: [{ path: 'userId', text: 'must be set.' }] }),
  },
  create: () => {
    throw new Error('not built in this test');
  },
};

const FORUM_PLUGINS = pluginSet([['D:/plugins/forum.js', { plugin: FORUM }]], BUILT_IN_PLUGINS);

const GITHUB = { repo: 'o/r', logins: ['me'], project: { owner: 'o', number: 3 }, assignedStatuses: ['Dev'] };

const TASK = { description: 'Develop it', requiresWorktree: true, template: '/plan-feature {{ticket.sourceKey}}' };

describe('checkSettings', () => {
  it('passes valid settings, and a disabled source whose own keys are incomplete', () => {
    expect(checkSettings({ sessions: { concurrency: 3 }, sources: { github: GITHUB, zoho: {} } }, BUILT_IN_PROVIDERS, new Set(['github']), undefined, TEST_PLUGINS)).toEqual([]);
  });

  it('checks a second source of one kind by its kind and names it in errors', () => {
    expect(checkSettings({ sources: { github: GITHUB, 'widgets-dashboard': { kind: 'github', repo: 'nope' } } }, BUILT_IN_PROVIDERS, new Set(['github', 'widgets-dashboard']), undefined, TEST_PLUGINS)).toEqual([
      'sources.widgets-dashboard.repo must be set to owner/name.',
    ]);
  });

  it('refuses a source named after another kind, including a plugin kind, and two GitHub sources on one board, even when off', () => {
    expect(
      checkSettings(
        {
          sources: {
            github: GITHUB,
            zoho: { kind: 'github' },
            forum: { kind: 'github' },
            'desk-again': { kind: 'zoho' },
            personal: { kind: 'github', project: { owner: 'O', number: 3 } },
            other: { kind: 'github', project: { owner: 'o', number: 4 } },
          },
        },
        BUILT_IN_PROVIDERS,
        new Set(),
        {},
        FORUM_PLUGINS,
      ),
    ).toEqual([
      'sources.zoho: zoho is a source kind, so a source of kind github needs another name.',
      'sources.forum: forum is a source kind, so a source of kind github needs another name.',
      'sources.personal.project: sources.github already reads project o/3.',
    ]);
  });

  it('reports the file errors that reject it whole', () => {
    expect(checkSettings({ sessions: { concurrency: 11, extra: 1 } }, BUILT_IN_PROVIDERS, new Set(), undefined, TEST_PLUGINS)).toEqual(['sessions.extra is not a setting.', 'sessions.concurrency must be a whole number from 1 to 10.']);
  });

  it("reports an enabled source's own keys, unknown sources and unknown template variables", () => {
    expect(
      checkSettings({
        sources: {
          github: { ...GITHUB, repo: 'nope', setupPrompt: '/init {{ticket.key}}' },
          forum: { setupPrompt: '{{x}}' },
          jira: {},
        },
      }, BUILT_IN_PROVIDERS, new Set(['github', 'forum', 'jira']), {}, FORUM_PLUGINS),
    ).toEqual([
      'sources.github.setupPrompt: Unknown template variable: ticket.key.',
      'sources.github.repo must be set to owner/name.',
      'sources.forum.setupPrompt: Unknown template variable: x.',
      'sources.forum.userId must be set.',
      'sources.jira: Volant Code has no source kind jira.',
    ]);
  });

  it('refuses a sources.adhoc section once, with no source kind or keys for it, even when a toggle was stored for it', () => {
    expect(checkSettings({ sources: { adhoc: { repoRoot: 'D:/scratch', setupPrompt: '{{x}}', userId: 3 } } }, BUILT_IN_PROVIDERS, new Set(['adhoc']), {}, FORUM_PLUGINS)).toEqual([
      'sources.adhoc: list its folder in Settings › Repositories.',
    ]);
  });

  it('reports each plugin that failed to load, and with it the kind it would have given', () => {
    const plugins = pluginSet([['D:/plugins/broken.js', { error: 'it could not be loaded: Cannot find module.' }], ['D:/plugins/forum2.js', { plugin: FORUM }]], BUILT_IN_PLUGINS);

    expect(checkSettings({ sources: { jira: {} } }, BUILT_IN_PROVIDERS, new Set(['jira']), {}, plugins)).toEqual([
      'plugins: D:/plugins/broken.js: it could not be loaded: Cannot find module.',
      'sources.jira: Volant Code has no source kind jira. plugins: D:/plugins/broken.js: it could not be loaded: Cannot find module.',
    ]);
  });

  it('reports a schedule whose playbook is missing, is a triage playbook, or needs a worktree', () => {
    const schedule = (playbook: string) => ({ playbook, repo: 'widgets', every: 'week', day: 'mon', at: '09:00' });

    expect(
      checkSettings({
        repos: [{ name: 'widgets', folder: 'D:/git/widgets' }],
        schedules: { ok: schedule('ops:cleanup'), gone: schedule('ops:gone'), triage: schedule('triage:github'), worktree: schedule('dev:develop') },
        playbooks: { 'ops:cleanup': { description: 'Clean up', template: '/cleanup-worktrees' }, 'triage:github': { description: 'Triage', kind: 'triage', template: 'Classify.' }, 'dev:develop': TASK },
      }, BUILT_IN_PROVIDERS, new Set(), undefined, TEST_PLUGINS),
    ).toEqual([
      'schedules.gone.playbook names no task playbook: ops:gone.',
      'schedules.triage.playbook names no task playbook: triage:github.',
      'schedules.worktree.playbook names dev:develop, which needs a worktree that a schedule cannot set up.',
    ]);
  });

  it("reports each playbook's errors and unknown template variables under its name", () => {
    expect(
      checkSettings({
        playbooks: {
          'dev:develop': TASK,
          'dev:x': { ...TASK, description: '', template: '{{nope}}' },
          'dev:y': { ...TASK, reports: 'done' },
          'triage:x': { description: 'Triage', kind: 'triage', template: 'Pick:\n{{playbooks}}\n' },
          'triage:y': { description: 'Triage', kind: 'triage', template: '{{ticket.sourceKey}}' },
          'dev:z': { ...TASK, template: '{{playbooks}}' },
          'Dev:x': TASK,
        },
      }, BUILT_IN_PROVIDERS, new Set(), undefined, TEST_PLUGINS),
    ).toEqual([
      'playbooks.dev:x: description is required.',
      'playbooks.dev:x: Unknown template variable: nope.',
      'playbooks.dev:y: reports must be a list of strings.',
      'playbooks.triage:y: Unknown template variable: ticket.sourceKey.',
      'playbooks.dev:z: Unknown template variable: playbooks.',
      'playbooks.Dev:x: Namespace and name must be lowercase letters, digits and hyphens.',
    ]);
  });

  it('rejects a playbooks value that is not an object', () => {
    expect(checkSettings({ playbooks: [TASK] }, BUILT_IN_PROVIDERS, new Set(), undefined, TEST_PLUGINS)).toEqual(['playbooks must be an object.']);
  });
});

describe('sourceIssues', () => {
  it('builds each issue of the source’s own parse from its full settings path and the plugin’s text, as issues that disable the source', () => {
    expect(sourceIssues('github', 'github', GITHUB, TEST_PLUGINS)).toEqual([]);
    expect(sourceIssues('zoho', 'zoho', { orgId: '1' }, TEST_PLUGINS)).toEqual([{ message: 'sources.zoho.agentId must be set to your Zoho agent ID, as a string.', path: 'sources.zoho.agentId', scope: 'source' }]);
    expect(sourceIssues('tools', 'github', { ...GITHUB, project: {} }, TEST_PLUGINS)).toEqual([{ message: 'sources.tools.project must give owner and number.', path: 'sources.tools.project', scope: 'source' }]);
    expect(sourceIssues('tools', 'github', { ...GITHUB, labels: { dashboard: 'dash' } }, TEST_PLUGINS)).toEqual([
      { message: 'sources.tools.labels.dashboard must name a repository as owner/name.', path: 'sources.tools.labels.dashboard', scope: 'source' },
    ]);
    expect(sourceIssues('forum', 'forum', { userId: '7' }, FORUM_PLUGINS)).toEqual([]);
    expect(sourceIssues('forum', 'forum', {}, FORUM_PLUGINS)).toEqual([{ message: 'sources.forum.userId must be set.', path: 'sources.forum.userId', scope: 'source' }]);
    expect(sourceIssues('forum', 'forum', { userId: '7' }, TEST_PLUGINS)).toEqual([{ message: 'sources.forum: Volant Code has no source kind forum.', path: 'sources.forum', scope: 'source' }]);
  });

  it('gives every issue a parse gives', () => {
    const two = pluginSet([['D:/plugins/forum.js', { plugin: { ...FORUM, settings: { fields: [], parse: () => ({ value: null, issues: [{ path: 'board', text: 'must be set.' }, { path: 'limit.max', text: 'must be a number.' }] }) } } }]], BUILT_IN_PLUGINS);

    expect(sourceIssues('help', 'forum', {}, two)).toEqual([
      { message: 'sources.help.board must be set.', path: 'sources.help.board', scope: 'source' },
      { message: 'sources.help.limit.max must be a number.', path: 'sources.help.limit.max', scope: 'source' },
    ]);
  });

  it('places the issue for an empty key at that key, as the file names it', () => {
    expect(sourceIssues('work', 'github', { ...GITHUB, '': 1 }, TEST_PLUGINS)).toEqual([{ message: 'sources.work. is not a setting.', path: 'sources.work.', scope: 'source' }]);
  });

  it.each([
    ['no issues', {}],
    ['no value', { issues: [] }],
    ['a value with issues', { value: {}, issues: [{ path: 'board', text: 'must be set.' }] }],
    ['an issue without a path', { value: null, issues: [{ text: 'must be set.' }] }],
    ['an issue whose path is not text', { value: null, issues: [{ path: 1, text: 'must be set.' }] }],
    ['an issue without a text', { value: null, issues: [{ path: 'board' }] }],
    ['an issue whose text is blank', { value: null, issues: [{ path: 'board', text: ' ' }] }],
    ['an issue with a whole message and no text', { value: null, issues: [{ path: 'board', message: 'board must be set.' }] }],
    ['a missing issue', { value: null, issues: new Array(1) }],
    ['no answer', undefined],
  ])("refuses a plugin's parse that gives %s", (_name, answer) => {
    const odd = pluginSet([['D:/plugins/forum.js', { plugin: { ...FORUM, settings: { fields: [], parse: () => answer as never } } }]], BUILT_IN_PLUGINS);

    expect(sourceIssues('forum', 'forum', {}, odd)).toEqual([
      { message: "sources.forum: the forum plugin's settings.parse must give a value and no issues, or null and issues that each give a path and a text.", path: 'sources.forum', scope: 'source' },
    ]);
  });

  it("gives a plugin's parse that throws as an issue on the source", () => {
    const throwing = pluginSet([['D:/plugins/forum.js', { plugin: { ...FORUM, settings: { fields: [], parse: () => { throw new Error('no board'); } } } }]], BUILT_IN_PLUGINS);

    expect(sourceIssues('forum', 'forum', {}, throwing)).toEqual([{ message: "sources.forum: the forum plugin's settings.parse failed: no board", path: 'sources.forum', scope: 'source' }]);
  });
});

describe('readSettingsFile', () => {
  it('gives an empty object and no version without a settings file', () => {
    expect(readSettingsFile(configDir())).toEqual({ path: settingsFile(), version: null, value: {}, error: null });
  });

  it('reports settings that are not JSON', () => {
    write(settingsFile(), '{ nope');

    const file = readSettingsFile(configDir());

    expect(file).toMatchObject({ value: null, version: fileVersion('{ nope') });
    expect(file.error).toMatch(/^settings\.json is not valid JSON: /);
  });

  it('gives web.remoteHosts and web.remoteLogins under their current names, in their place, so a save writes those, and drops one whose current name is also set', () => {
    write(settingsFile(), JSON.stringify({ web: { port: 0, remoteHosts: ['pc.tail.ts.net'], remoteLogins: ['a@example.com'], tailscale: true } }));
    const read = readSettingsFile(configDir()).value as { web: Record<string, unknown> };

    expect(Object.entries(read.web)).toEqual([['port', 0], ['allowedHosts', ['pc.tail.ts.net']], ['allowedLogins', ['a@example.com']], ['tailscale', true]]);

    write(settingsFile(), JSON.stringify({ web: { remoteHosts: ['old.tail.ts.net'], allowedHosts: ['new.tail.ts.net'] } }));
    expect(readSettingsFile(configDir()).value).toEqual({ web: { allowedHosts: ['new.tail.ts.net'] } });
  });
});

describe('older settings keys', () => {
  it('loads web.remoteHosts and web.remoteLogins as web.allowedHosts and web.allowedLogins, and warns when both names are set, the current one winning', () => {
    write(settingsFile(), JSON.stringify({ web: { remoteHosts: ['pc.tail.ts.net'], remoteLogins: ['a@example.com'] } }));
    const older = loadConfig(configDir(), BUILT_IN_PROVIDERS, undefined, undefined, TEST_PLUGINS);

    expect(older).toMatchObject({ settingsError: null, settingsWarnings: [], settings: { web: { allowedHosts: ['pc.tail.ts.net'], allowedLogins: ['a@example.com'] } } });

    write(settingsFile(), JSON.stringify({ web: { remoteHosts: ['old.tail.ts.net'], allowedHosts: ['new.tail.ts.net'], remoteLogins: ['a@example.com'] } }));
    const both = loadConfig(configDir(), BUILT_IN_PROVIDERS, undefined, undefined, TEST_PLUGINS);

    expect(both).toMatchObject({ settingsError: null, settings: { web: { allowedHosts: ['new.tail.ts.net'], allowedLogins: ['a@example.com'] } } });
    expect(both.settingsWarnings).toEqual(['web.remoteHosts is ignored because web.allowedHosts is set; remove it.']);
  });

  it('names the current key in an older key’s error, and saves with both names set, since the warning does not refuse a save', () => {
    expect(checkSettings({ web: { remoteHosts: ['https://pc'] } }, BUILT_IN_PROVIDERS, new Set(), undefined, TEST_PLUGINS)).toEqual(['web.allowedHosts must be a list of host names such as pc.tailnet.ts.net, without a port.']);
    expect(saveSettings(configDir(), { web: { remoteHosts: ['old.tail.ts.net'], allowedHosts: ['new.tail.ts.net'] } }, null, BUILT_IN_PROVIDERS, new Set(), undefined, TEST_PLUGINS).errors).toEqual([]);
  });
});

describe('loadConfig', () => {
  it('rejects unused failed or duplicate plugin modules at startup and preserves the active configuration on reload', () => {
    write(settingsFile(), JSON.stringify({ sessions: { concurrency: 3 }, playbooks: { 'dev:develop': TASK } }));
    const valid = loadConfig(configDir(), BUILT_IN_PROVIDERS, undefined, undefined, TEST_PLUGINS);
    const cases = [
      pluginSet([['D:/plugins/missing.js', { error: 'missing module' }]], BUILT_IN_PLUGINS),
      pluginSet([['D:/plugins/one.js', { plugin: FORUM }], ['D:/plugins/two.js', { plugin: FORUM }]], BUILT_IN_PLUGINS),
    ];
    for (const plugins of cases) {
      write(settingsFile(), JSON.stringify({ plugins: ['D:/plugins/unavailable.js'], sessions: { concurrency: 4 } }));
      const initial = loadConfig(configDir(), BUILT_IN_PROVIDERS, undefined, {}, plugins);
      expect(initial.settingsError).toBe(plugins.errors.join(' '));
      expect(initial.settings.sessions.concurrency).toBe(2);
      const reloaded = loadConfig(configDir(), BUILT_IN_PROVIDERS, valid, {}, plugins);
      expect(reloaded.settingsError).toBe(plugins.errors.join(' '));
      expect(reloaded.settings).toBe(valid.settings);
      expect(reloaded.playbooks).toBe(valid.playbooks);
    }
  });

  it('reads the playbooks from settings.json and leaves out invalid ones', () => {
    write(settingsFile(), JSON.stringify({ playbooks: { 'dev:develop': TASK, 'dev:bad': { description: 'x' } } }));

    const config = loadConfig(configDir(), BUILT_IN_PROVIDERS, undefined, undefined, TEST_PLUGINS);

    expect([...config.playbooks.keys()]).toEqual(['dev:develop']);
    expect(config.playbooks.get('dev:develop')).toMatchObject({ requiresWorktree: true, template: '/plan-feature {{ticket.sourceKey}}' });
    expect(config.playbookErrors).toEqual([{ name: 'dev:bad', error: 'The prompt template is empty.' }]);
    expect(config.settingsError).toBeNull();
  });

  it("leaves out a playbook that sessions.provider runs in Codex in a mode Codex cannot finish in, and reports it on a check", () => {
    const settings = { sessions: { provider: 'codex' }, playbooks: { 'dev:develop': TASK, 'dev:edits': { ...TASK, permissionMode: 'acceptEdits' }, 'dev:claude': { ...TASK, provider: 'claude', permissionMode: 'acceptEdits' } } };

    write(settingsFile(), JSON.stringify(settings));

    const config = loadConfig(configDir(), BUILT_IN_PROVIDERS, undefined, undefined, TEST_PLUGINS);
    const error = 'sessions.provider runs this playbook in Codex, whose permissionMode must be one of auto, plan, dontAsk, bypassPermissions.';

    expect([...config.playbooks.keys()]).toEqual(['dev:claude', 'dev:develop']);
    expect(config.playbookErrors).toEqual([{ name: 'dev:edits', error }]);
    expect(checkSettings(settings, BUILT_IN_PROVIDERS, new Set(), undefined, TEST_PLUGINS)).toEqual([`playbooks.dev:edits: ${error}`]);
    expect(checkSettings({ ...settings, sessions: { provider: 'claude' } }, BUILT_IN_PROVIDERS, new Set(), undefined, TEST_PLUGINS)).toEqual([]);
  });

  it('keeps the previous settings and playbooks when the file is invalid, and has none without a file', () => {
    write(settingsFile(), JSON.stringify({ sessions: { concurrency: 3 }, playbooks: { 'dev:develop': TASK } }));

    const valid = loadConfig(configDir(), BUILT_IN_PROVIDERS, undefined, undefined, TEST_PLUGINS);

    write(settingsFile(), JSON.stringify({ sessions: { concurrency: 0 }, playbooks: {} }));

    const invalid = loadConfig(configDir(), BUILT_IN_PROVIDERS, valid, undefined, TEST_PLUGINS);

    expect(invalid.settings.sessions.concurrency).toBe(3);
    expect([...invalid.playbooks.keys()]).toEqual(['dev:develop']);
    expect(invalid.settingsError).toBe('sessions.concurrency must be a whole number from 1 to 10.');

    write(settingsFile(), '{ nope');
    expect([...loadConfig(configDir(), BUILT_IN_PROVIDERS, valid, undefined, TEST_PLUGINS).playbooks.keys()]).toEqual(['dev:develop']);
  });
});

describe('labels and default repositories between sources', () => {
  it('refuses a label that names a source or repeats for another repository', () => {
    expect(
      checkSettings({ sources: { github: { ...GITHUB, labels: { 'o/dash': 'dash', 'o/x': 'personal', 'o/y': 'gh' } }, personal: { kind: 'github', labels: { 'o/other': 'dash', 'O/Dash': 'dash' } } } }, BUILT_IN_PROVIDERS, new Set(), undefined, TEST_PLUGINS),
    ).toEqual(['sources.github.labels.o/x: personal names a source.', 'sources.github.labels.o/y: gh names a source.', 'sources.personal.labels.o/other: dash already labels o/dash.']);
  });

  it("refuses a default repository other than the one the source's tickets record, at check, save and load, and allows one for a source without tickets", () => {
    const moved = { sources: { github: { ...GITHUB, repo: 'O/Elsewhere' } } };
    const error = 'sources.github.repo cannot change from o/r while the source has tickets; add another source for o/elsewhere.';

    expect(checkSettings(moved, BUILT_IN_PROVIDERS, new Set(), { github: 'o/r' }, TEST_PLUGINS)).toEqual([error]);
    expect(checkSettings({ sources: { github: { ...GITHUB, repo: 'O/R' } } }, BUILT_IN_PROVIDERS, new Set(), { github: 'o/r' }, TEST_PLUGINS)).toEqual([]);
    expect(checkSettings(moved, BUILT_IN_PROVIDERS, new Set(), { personal: 'o/r' }, TEST_PLUGINS)).toEqual([]);

    write(settingsFile(), JSON.stringify({ sources: { github: GITHUB } }));
    const valid = loadConfig(configDir(), BUILT_IN_PROVIDERS, undefined, { github: 'o/r' }, TEST_PLUGINS);
    write(settingsFile(), JSON.stringify(moved));
    expect(loadConfig(configDir(), BUILT_IN_PROVIDERS, valid, { github: 'o/r' }, TEST_PLUGINS)).toMatchObject({ settingsError: error, settings: valid.settings });
    expect(saveSettings(configDir(), moved, fileVersion(readFileSync(settingsFile(), 'utf8')), BUILT_IN_PROVIDERS, new Set(), { github: 'o/r' }, TEST_PLUGINS)).toEqual({ errors: [error], version: null });
  });
});

describe("a plugin's describe", () => {
  it('accepts a plugin that describes no default repository, and rejects one that names its default repository home', () => {
    const plugins = pluginSet([['D:/plugins/forum.js', { plugin: { ...FORUM, describe: () => ({ defaultRepository: null, labels: [], claims: [] }) } }]], BUILT_IN_PLUGINS);
    const named = pluginSet([['D:/plugins/forum.js', { plugin: { ...FORUM, describe: () => ({ home: { repository: 'acme/app', setting: 'userId' }, labels: [], claims: [] }) as never } }]], BUILT_IN_PLUGINS);
    const value = { sources: { forum: { userId: '1' } } };

    expect(checkSettings(value, BUILT_IN_PROVIDERS, new Set(), {}, plugins)).toEqual([]);
    expect(checkSettings(value, BUILT_IN_PROVIDERS, new Set(), {}, named)).toEqual(["sources.forum: the forum plugin's describe must give defaultRepository, labels and claims."]);
    write(settingsFile(), JSON.stringify(value));
    expect(loadConfig(configDir(), BUILT_IN_PROVIDERS, undefined, {}, plugins)).toMatchObject({
      settingsError: null,
      settings: { sources: { forum: { identity: { defaultRepository: null, labels: [], claims: [] } } } },
    });
  });

  it('rejects the file when describe throws or gives a malformed identity, and loads the identity of one that answers', () => {
    const withDescribe = (describe: NonNullable<SourcePlugin['describe']>) => pluginSet([['D:/plugins/forum.js', { plugin: { ...FORUM, describe } }]], BUILT_IN_PLUGINS);
    const value = { sources: { forum: { userId: '1' } } };

    expect(checkSettings(value, BUILT_IN_PROVIDERS, new Set(), {}, withDescribe(() => { throw new Error('no default repository'); }))).toEqual(["sources.forum: the forum plugin's describe failed: no default repository"]);
    expect(checkSettings(value, BUILT_IN_PROVIDERS, new Set(), {}, withDescribe(() => ({ defaultRepository: 'acme/app' }) as never))).toEqual(["sources.forum: the forum plugin's describe must give defaultRepository, labels and claims."]);

    const identity = { defaultRepository: { repository: 'acme/app', setting: 'userId' }, labels: [{ repository: 'acme/tools', label: 'tools', setting: 'userId' }], claims: [] };

    write(settingsFile(), JSON.stringify(value));
    expect(loadConfig(configDir(), BUILT_IN_PROVIDERS, undefined, {}, withDescribe(() => identity)).settings.sources['forum']!.identity).toEqual(identity);
    expect(loadConfig(configDir(), BUILT_IN_PROVIDERS, undefined, {}, FORUM_PLUGINS).settings.sources['forum']!.identity).toEqual({ defaultRepository: null, labels: [], claims: [] });
  });

  it('loads the one answer it checked, with repositories in lowercase and only the declared fields', () => {
    const answers = [
      { defaultRepository: { repository: 'Acme/App', setting: 'userId', extra: () => null }, labels: [{ repository: 'Acme/Tools', label: 'tools', setting: 'userId' }], claims: [] },
      { defaultRepository: { repository: 'acme/other', setting: 'userId' }, labels: [], claims: [] },
    ];
    let calls = 0;
    const plugins = pluginSet([['D:/plugins/forum.js', { plugin: { ...FORUM, describe: () => answers[Math.min(calls++, 1)] as never } }]], BUILT_IN_PLUGINS);

    write(settingsFile(), JSON.stringify({ sources: { forum: { userId: '1' } } }));

    expect(loadConfig(configDir(), BUILT_IN_PROVIDERS, undefined, { forum: 'acme/app' }, plugins)).toMatchObject({
      settingsError: null,
      settings: { sources: { forum: { identity: { defaultRepository: { repository: 'acme/app', setting: 'userId' }, labels: [{ repository: 'acme/tools', label: 'tools', setting: 'userId' }], claims: [] } } } },
    });
    expect(Object.keys(loadConfig(configDir(), BUILT_IN_PROVIDERS, undefined, { forum: 'acme/other' }, plugins).settings.sources['forum']!.identity!.defaultRepository!)).toEqual(['repository', 'setting']);
    expect(calls).toBe(2);
  });
});

describe('loadConfig between sources', () => {
  it('keeps the last valid settings when two GitHub sources read one board', () => {
    write(settingsFile(), JSON.stringify({ sources: { github: GITHUB } }));
    const valid = loadConfig(configDir(), BUILT_IN_PROVIDERS, undefined, undefined, TEST_PLUGINS);
    write(settingsFile(), JSON.stringify({ sources: { github: GITHUB, personal: { kind: 'github', project: GITHUB.project } } }));
    const invalid = loadConfig(configDir(), BUILT_IN_PROVIDERS, valid, undefined, TEST_PLUGINS);

    expect(invalid.settingsError).toBe('sources.personal.project: sources.github already reads project o/3.');
    expect(Object.keys(invalid.settings.sources)).toEqual(['github']);
  });
});

describe('saveSettings', () => {
  it('writes formatted JSON over the version it was read at, and creates a missing file', () => {
    expect(saveSettings(configDir(), { sessions: { concurrency: 1 } }, null, BUILT_IN_PROVIDERS, new Set(['github']), undefined, TEST_PLUGINS)).toEqual({ errors: [], version: readSettingsFile(configDir()).version });
    expect(readFileSync(settingsFile(), 'utf8')).toBe('{\n  "sessions": {\n    "concurrency": 1\n  }\n}\n');

    const version = readSettingsFile(configDir()).version;

    expect(saveSettings(configDir(), { sources: { github: GITHUB } }, version, BUILT_IN_PROVIDERS, new Set(['github']), undefined, TEST_PLUGINS)).toEqual({ errors: [], version: readSettingsFile(configDir()).version });
    expect(JSON.parse(readFileSync(settingsFile(), 'utf8'))).toEqual({ sources: { github: GITHUB } });
  });

  it('refuses a file changed since it was read, and invalid settings, leaving the file alone', () => {
    write(settingsFile(), '{}');

    expect(saveSettings(configDir(), { triage: {} }, fileVersion('{"old": 1}'), BUILT_IN_PROVIDERS, new Set(['github']), undefined, TEST_PLUGINS)).toEqual({ errors: ['settings.json changed on disk after the editor read it. Discard your changes and open Settings again to load it.'], version: null });
    expect(saveSettings(configDir(), { triage: {} }, null, BUILT_IN_PROVIDERS, new Set(['github']), undefined, TEST_PLUGINS)).toEqual({ errors: ['settings.json changed on disk after the editor read it. Discard your changes and open Settings again to load it.'], version: null });
    expect(saveSettings(configDir(), { triage: { timeoutSeconds: 0 } }, fileVersion('{}'), BUILT_IN_PROVIDERS, new Set(['github']), undefined, TEST_PLUGINS)).toEqual({ errors: ['triage.timeoutSeconds must be a whole number of at least 1.'], version: null });
    expect(readFileSync(settingsFile(), 'utf8')).toBe('{}');
  });

  it('writes valid playbooks, and refuses an invalid one, leaving the file alone', () => {
    write(settingsFile(), '{}');

    expect(saveSettings(configDir(), { playbooks: { 'dev:develop': { ...TASK, template: '{{nope}}' } } }, fileVersion('{}'), BUILT_IN_PROVIDERS, new Set(['github']), undefined, TEST_PLUGINS)).toEqual({
      errors: ['playbooks.dev:develop: Unknown template variable: nope.'],
      version: null,
    });
    expect(readFileSync(settingsFile(), 'utf8')).toBe('{}');
    expect(saveSettings(configDir(), { playbooks: { 'dev:develop': TASK } }, fileVersion('{}'), BUILT_IN_PROVIDERS, new Set(['github']), undefined, TEST_PLUGINS)).toEqual({ errors: [], version: readSettingsFile(configDir()).version });
    expect(JSON.parse(readFileSync(settingsFile(), 'utf8'))).toEqual({ playbooks: { 'dev:develop': TASK } });
  });
});
