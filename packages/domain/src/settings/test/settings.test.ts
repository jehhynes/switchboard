import { describe, expect, it } from 'vitest';
import { parseSettings as parseIssues } from '../settings.js';
import type { ProviderDeclarations } from '../../contract/provider.js';
import { PROVIDERS, STUB_PROVIDERS } from '../../providers/test/providers.js';

/** The parse with each issue as its message, as most of these tests read it; the paths and scopes have tests of their own. */
function parseSettings(text: string, providers: ProviderDeclarations) {
  const result = parseIssues(text, providers);

  return 'errors' in result ? { errors: result.errors.map((issue) => issue.message) } : result;
}

describe('parseSettings', () => {
  it('reads the settings each registered provider declares by their type, and takes the first provider as the default agent', () => {
    const sessions = (value: unknown) => {
      const result = parseSettings(JSON.stringify({ sessions: value }), STUB_PROVIDERS);

      return 'settings' in result ? result.settings.sessions : result;
    };

    expect(sessions({})).toEqual({ provider: 'acme', concurrency: 2, acmePath: 'acme', acme: { mode: 'careful', fast: false, model: '' }, betaMode: 'careful', nodePath: 'node', installHooks: true, autoStart: true });
    expect(sessions({ provider: 'beta', acmePath: '/opt/acme', acme: { mode: 'bold', fast: true, model: 'acme-2' } })).toMatchObject({ provider: 'beta', acmePath: '/opt/acme', acme: { mode: 'bold', fast: true, model: 'acme-2' } });
    // The built-in providers' keys are not settings without them.
    expect(sessions({ provider: 'claude', model: 'opus', codex: {}, acme: { mode: 'wild', speed: 1, fast: 'yes' }, acmePath: '' })).toEqual({
      errors: [
        'sessions.model is not a setting.',
        'sessions.codex is not a setting.',
        'sessions.acme.speed is not a setting.',
        'sessions.provider must be one of acme, beta.',
        'sessions.acmePath must be a path.',
        'sessions.acme.mode must be one of careful, bold.',
        'sessions.acme.fast must be true or false.',
      ],
    });
    expect(sessions({ acme: 'on' })).toEqual({ errors: ['sessions.acme must be an object.'] });
    expect(parseSettings('{}', [])).toMatchObject({ settings: { sessions: { provider: '', concurrency: 2 } } });
    expect(parseSettings('{"sessions":{"provider":"acme"}}', [])).toEqual({ errors: ['sessions.provider must be one of .'] });
  });

  it('fills defaults for an empty object', () => {
    expect(parseSettings('{}', PROVIDERS)).toEqual({
      settings: {
        plugins: [],
        sessions: { provider: 'claude', concurrency: 2, permissionMode: 'auto', model: '', claudePath: 'claude', codexPath: 'codex', nodePath: 'node', codex: { permissionMode: 'auto', model: '' }, installHooks: true, autoStart: true, codeMode: false },
        triage: { model: '', concurrency: 2, timeoutSeconds: 180 },
        repos: [],
        primaryRepo: '',
        sources: {},
        schedules: {},
        alerts: { surface: 'auto', needsYouSound: true },
        web: { port: 47616, iframeBrowser: false, allowedHosts: [], allowedLogins: [], tailscale: false, messageTimes: false, foldReplyDetails: false, holdToTalk: false, background: { light: { dim: 60, blur: 24 }, dark: { dim: 60, blur: 24 } } },
      },
      warnings: [],
    });
  });

  it('allows all as a source name after volume reporting was removed', () => {
    expect(parseSettings(JSON.stringify({ sources: { all: { kind: 'zoho' } } }), PROVIDERS)).toMatchObject({ settings: { sources: { all: { kind: 'zoho' } } } });
  });

  it('refuses plugins that are not a list of absolute or ~ paths', () => {
    for (const plugins of ['D:/plugins/forum.js', [1], ['plugins/forum.js'], ['']]) {
      expect(parseSettings(JSON.stringify({ plugins }), PROVIDERS)).toEqual({ errors: ['plugins must list module paths, each absolute or starting with ~.'] });
    }
  });

  it('reads every value and passes source-specific keys through', () => {
    const result = parseSettings(
      JSON.stringify({
        plugins: ['~/plugins/forum.js', 'D:/plugins/desk.js', '/opt/plugins/desk.js', 'D:/plugins/desk.js'],
        sessions: { provider: 'codex', concurrency: 10, permissionMode: 'acceptEdits', model: 'opus', claudePath: '/opt/claude/bin/claude', codexPath: '/opt/codex/bin/codex', nodePath: 'C:/nodejs/node.exe', codex: { permissionMode: 'plan', model: 'gpt-6' }, installHooks: false, autoStart: false, codeMode: true },
        triage: { model: 'claude-sonnet-5', concurrency: 1, timeoutSeconds: 60 },
        repos: [{ name: 'acme/widgets', folder: 'D:/git/widgets' }],
        primaryRepo: 'acme/widgets',
        sources: {
          github: { pollIntervalSeconds: 300, triagePlaybook: 'triage:github', setupPrompt: '/init-worktree {{ticket.sourceKey}}', repo: 'acme/widgets', logins: ['work-login'] },
        },
        alerts: { surface: 'web', needsYouSound: false },
        web: { port: 0, iframeBrowser: true, allowedHosts: ['PC.tailnet.ts.net', 'pc.tailnet.ts.net '], allowedLogins: ['Alex@Example.com'], tailscale: true, messageTimes: true, foldReplyDetails: true, holdToTalk: true, background: { light: { dim: 75, blur: 30 }, dark: { dim: 30, blur: 0 } } },
      }), PROVIDERS
    );

    expect(result).toEqual({
      settings: {
        plugins: ['~/plugins/forum.js', 'D:/plugins/desk.js', '/opt/plugins/desk.js'],
        sessions: { provider: 'codex', concurrency: 10, permissionMode: 'acceptEdits', model: 'opus', claudePath: '/opt/claude/bin/claude', codexPath: '/opt/codex/bin/codex', nodePath: 'C:/nodejs/node.exe', codex: { permissionMode: 'plan', model: 'gpt-6' }, installHooks: false, autoStart: false, codeMode: true },
        triage: { model: 'claude-sonnet-5', concurrency: 1, timeoutSeconds: 60 },
        repos: [{ name: 'acme/widgets', folder: 'D:/git/widgets' }],
        primaryRepo: 'acme/widgets',
        sources: {
          github: {
            kind: 'github',
            pollIntervalSeconds: 300,
            repository: '',
            triagePlaybook: 'triage:github',
            setupPrompt: '/init-worktree {{ticket.sourceKey}}',
            namespace: '',
            options: { repo: 'acme/widgets', logins: ['work-login'] },
          },
        },
        schedules: {},
        alerts: { surface: 'web', needsYouSound: false },
        web: { port: 0, iframeBrowser: true, allowedHosts: ['pc.tailnet.ts.net'], allowedLogins: ['alex@example.com'], tailscale: true, messageTimes: true, foldReplyDetails: true, holdToTalk: true, background: { light: { dim: 75, blur: 30 }, dark: { dim: 30, blur: 0 } } },
      },
      warnings: [],
    });
  });

  it('reads the fold reply details setting and defaults it to off', () => {
    const fold = (web: Record<string, unknown>) => {
      const result = parseSettings(JSON.stringify({ web }), PROVIDERS);

      return 'settings' in result ? result.settings.web.foldReplyDetails : result.errors;
    };

    expect(fold({})).toBe(false);
    expect(fold({ foldReplyDetails: true })).toBe(true);
    expect(fold({ foldReplyDetails: 'yes' })).toEqual(['web.foldReplyDetails must be true or false.']);
  });

  it('refuses a web port outside 0 to 65535 and other web keys', () => {
    expect(parseSettings('{"web":{"port":65536,"host":"0.0.0.0"}}', PROVIDERS)).toEqual({ errors: ['web.host is not a setting.', 'web.port must be a whole number from 0 to 65535.'] });
    expect(parseSettings('{"web":{"port":1.5}}', PROVIDERS)).toEqual({ errors: ['web.port must be a whole number from 0 to 65535.'] });
    expect(parseSettings('{"web":{"iframeBrowser":"yes"}}', PROVIDERS)).toEqual({ errors: ['web.iframeBrowser must be true or false.'] });
    expect(parseSettings('{"web":{"messageTimes":1}}', PROVIDERS)).toEqual({ errors: ['web.messageTimes must be true or false.'] });
  });

  it("refuses a background or a scheme's that is not an object, Dim or Blur outside their ranges, and other background keys", () => {
    const errors = (web: unknown) => {
      const result = parseSettings(JSON.stringify({ web }), PROVIDERS);

      return 'errors' in result ? result.errors : [];
    };

    expect(errors({ background: 'dusk.png' })).toEqual(['web.background must be an object.']);
    expect(errors({ background: { light: 'dusk.png' } })).toEqual(['web.background.light must be an object.']);
    // Dim and Blur sit under a scheme, so the shape before the schemes is refused.
    expect(errors({ background: { dim: 40 } })).toEqual(['web.background.dim is not a setting.']);
    expect(errors({ background: { dark: { dim: 91, blur: -1, fit: 'cover' } } })).toEqual(['web.background.dark.fit is not a setting.', expect.stringMatching(/^web\.background\.dark\.dim must be a whole number from 0 to 90\./), expect.stringMatching(/^web\.background\.dark\.blur must be a whole number from 0 to 48\./)]);
    expect(errors({ background: { light: { dim: 90, blur: 48 }, dark: { dim: 0, blur: 0 } } })).toEqual([]);
  });

  it("reads each scheme's Dim and Blur on its own, an unset scheme at the defaults", () => {
    const result = parseSettings(JSON.stringify({ web: { background: { dark: { dim: 40 } } } }), PROVIDERS);

    expect('settings' in result ? result.settings.web.background : result).toEqual({ light: { dim: 60, blur: 24 }, dark: { dim: 40, blur: 24 } });
  });

  it('refuses a remote host with a port, a scheme, an IP address or one label, a login with spaces, and a tailscale that is not true or false', () => {
    const hosts = 'web.allowedHosts must be a list of host names such as pc.tailnet.ts.net, without a port.';

    for (const host of ['pc.tailnet.ts.net:443', 'https://pc.tailnet.ts.net', '100.64.0.1', 'localhost', '', '*.ts.net', 'pc..ts.net']) {
      expect(parseSettings(JSON.stringify({ web: { allowedHosts: [host] } }), PROVIDERS)).toEqual({ errors: [hosts] });
    }

    expect(parseSettings('{"web":{"allowedHosts":"pc.tailnet.ts.net"}}', PROVIDERS)).toEqual({ errors: [hosts] });
    expect(parseSettings('{"web":{"allowedLogins":["alex example"]}}', PROVIDERS)).toEqual({ errors: ['web.allowedLogins must be a list of logins without spaces.'] });
    expect(parseSettings('{"web":{"tailscale":"yes"}}', PROVIDERS)).toEqual({ errors: ['web.tailscale must be true or false.'] });
  });

  it('reads web.remoteHosts and web.remoteLogins as their current names, and gives a warning at the older key when both names are set', () => {
    expect(parseIssues('{"web":{"remoteHosts":["PC.tail.ts.net"],"remoteLogins":["A@example.com"]}}', PROVIDERS)).toMatchObject({ settings: { web: { allowedHosts: ['pc.tail.ts.net'], allowedLogins: ['a@example.com'] } }, warnings: [] });
    expect(parseIssues('{"web":{"allowedLogins":["b@example.com"],"remoteLogins":["a@example.com"]}}', PROVIDERS)).toMatchObject({
      settings: { web: { allowedLogins: ['b@example.com'] } },
      warnings: [{ path: 'web.remoteLogins', message: 'web.remoteLogins is ignored because web.allowedLogins is set; remove it.', scope: 'warning' }],
    });
    expect(parseSettings('{"web":{"remoteLogins":["a b"]}}', PROVIDERS)).toEqual({ errors: ['web.allowedLogins must be a list of logins without spaces.'] });
  });

  it('refuses a needs-you sound that is not true or false, and the voice section, whose settings moved to alerts and web', () => {
    expect(parseSettings('{"alerts":{"needsYouSound":"yes"}}', PROVIDERS)).toEqual({ errors: ['alerts.needsYouSound must be true or false.'] });
    expect(parseSettings('{"voice":{"briefReplies":true,"needsYouSound":false}}', PROVIDERS)).toEqual({ errors: ['settings.voice is not a setting.'] });
  });

  it('refuses an alerts.surface outside its choices, and other alerts keys', () => {
    expect(parseSettings('{"alerts":{"surface":"both","sound":true}}', PROVIDERS)).toEqual({ errors: ['alerts.sound is not a setting.', 'alerts.surface must be one of auto, web, system.'] });
    expect(parseSettings('{"alerts":"web"}', PROVIDERS)).toMatchObject({ errors: [expect.stringContaining('alerts')] });
  });

  it('fills defaults for a source that sets nothing', () => {
    expect(parseSettings('{"sources":{"forum":{}}}', PROVIDERS)).toEqual({
      settings: expect.objectContaining({
        sources: { forum: { kind: 'forum', pollIntervalSeconds: 300, repository: '', triagePlaybook: '', setupPrompt: '', namespace: '', options: {} } },
      }),
      warnings: [],
    });
  });

  it('refuses sources.adhoc, whose folder moved to repos, and the old repoRoot keys', () => {
    expect(parseSettings(JSON.stringify({ sources: { adhoc: {} } }), PROVIDERS)).toEqual({ errors: ['sources.adhoc: list its folder in Settings › Repositories.'] });
    expect(parseSettings(JSON.stringify({ sources: { github: { repoRoot: 'D:/git/widgets' } }, schedules: { nightly: { playbook: 'ops:x', repoRoot: 'D:/git/widgets' } } }), PROVIDERS)).toEqual({
      errors: [
        'sources.github.repoRoot is no longer a setting; list its folder in Settings › Repositories.',
        'schedules.nightly.repoRoot is no longer a setting; list its folder in Settings › Repositories.',
        'schedules.nightly.repo must name a repository in Settings › Repositories.',
      ],
    });
  });

  describe('repos', () => {
    const repos = (entries: unknown, rest: Record<string, unknown> = {}) => parseIssues(JSON.stringify({ repos: entries, ...rest }), PROVIDERS);

    it('reads each entry in order, and lets sources and schedules name one', () => {
      const listed = [
        { name: 'acme/app', folder: 'D:\\git\\app' },
        { name: 'acme/owner.github.io', folder: '/home/me/site' },
        { name: 'notes', folder: 'D:/notes' },
      ];

      expect(repos(listed, { sources: { desk: { repository: 'notes' } }, schedules: { nightly: { playbook: 'ops:x', repo: 'acme/app' } } })).toMatchObject({
        settings: { repos: listed, sources: { desk: { repository: 'notes', options: {} } }, schedules: { nightly: { repo: 'acme/app' } } },
      });
    });

    it('refuses a bad name, a repeated name or folder, a relative folder and other keys, each at its entry', () => {
      expect(
        repos([
          { name: 'acme/app', folder: 'D:/git/app' },
          { name: 'Acme/App', folder: 'D:/git/other' },
          { name: 'acme/app', folder: 'D:/git/third' },
          { name: 'site', folder: 'd:\\git\\app\\' },
          { name: 'a/b/c', folder: 'git/app', branch: 'main' },
          { name: '', folder: '' },
          'D:/git/app',
        ]),
      ).toEqual({
        errors: [
          { path: 'repos[1].name', message: 'repos[1].name must be lowercase letters, digits, ., _ and -, with at most one /, such as acme/app.', scope: 'file' },
          { path: 'repos[2].name', message: 'repos[2].name: acme/app is listed twice.', scope: 'file' },
          { path: 'repos[3].folder', message: 'repos[3].folder: d:\\git\\app\\ is already listed as acme/app.', scope: 'file' },
          { path: 'repos[4].branch', message: 'repos[4].branch is not a setting.', scope: 'file' },
          { path: 'repos[4].name', message: 'repos[4].name must be lowercase letters, digits, ., _ and -, with at most one /, such as acme/app.', scope: 'file' },
          { path: 'repos[4].folder', message: 'repos[4].folder must be an absolute path.', scope: 'file' },
          { path: 'repos[5].name', message: 'repos[5].name must be lowercase letters, digits, ., _ and -, with at most one /, such as acme/app.', scope: 'file' },
          { path: 'repos[5].folder', message: 'repos[5].folder must be an absolute path.', scope: 'file' },
          { path: 'repos[6]', message: 'repos[6] must be an object with a name and a folder.', scope: 'file' },
        ],
      });
      expect(repos({ app: 'D:/git/app' })).toEqual({ errors: [{ path: 'repos', message: 'repos must be a list of repositories, each with a name and a folder.', scope: 'file' }] });
    });

    it('refuses a primary repository the list lacks or that is not a name', () => {
      expect(repos([{ name: 'acme/app', folder: 'D:/git/app' }], { primaryRepo: 'acme/site' })).toEqual({
        errors: [{ path: 'primaryRepo', message: 'primaryRepo names acme/site, which is not in Settings › Repositories.', scope: 'file' }],
      });
      expect(repos([{ name: 'acme/app', folder: 'D:/git/app' }], { primaryRepo: 3 })).toEqual({
        errors: [{ path: 'primaryRepo', message: 'primaryRepo must be the name of a repository in Settings › Repositories.', scope: 'file' }],
      });
      // Empty chooses none, as leaving it out does.
      expect(repos([{ name: 'acme/app', folder: 'D:/git/app' }], { primaryRepo: '' })).toMatchObject({ settings: { primaryRepo: '' } });
    });

    it("refuses a source's repository or a schedule's repo that names no entry", () => {
      expect(repos([{ name: 'acme/app', folder: 'D:/git/app' }], { sources: { desk: { repository: 'notes' } }, schedules: { nightly: { playbook: 'ops:x', repo: 'acme/site' } } })).toEqual({
        errors: [
          { path: 'sources.desk.repository', message: 'sources.desk.repository names notes, which is not in Settings › Repositories.', scope: 'file' },
          { path: 'schedules.nightly.repo', message: 'schedules.nightly.repo names acme/site, which is not in Settings › Repositories.', scope: 'file' },
        ],
      });
    });
  });

  it('keeps plain relative folders without trailing slashes or repeats', () => {
    const parsed = parseSettings('{"sources":{"github":{"explorerFolders":["out/reports/", "tmp", "tmp"]}}}', PROVIDERS);

    expect('settings' in parsed && parsed.settings.sources['github']).toMatchObject({ explorerFolders: ['out/reports', 'tmp'], options: {} });
  });

  it('refuses folders that are not plain or are hidden', () => {
    for (const folders of ['"out"', '["../x"]', '["/abs"]', '["C:/x"]', '["a\\\\b"]', '["a//b"]', '[".git"]', '["pkg/node_modules"]', '[""]', '[1]']) {
      expect(parseSettings(`{"sources":{"github":{"explorerFolders":${folders}}}}`, PROVIDERS)).toEqual({ errors: [expect.stringMatching(/^sources\.github\.explorerFolders must be a list of folders relative to the worktree/)] });
    }
  });

  it('rejects invalid JSON and a non-object', () => {
    expect(parseSettings('{', PROVIDERS)).toEqual({ errors: [expect.stringMatching(/^settings\.json is not valid JSON: /)] });
    expect(parseSettings('[]', PROVIDERS)).toEqual({ errors: ['settings.json must contain an object.'] });
  });

  it('lists every invalid value', () => {
    const result = parseSettings(
      JSON.stringify({
        extra: 1,
        sessions: { provider: 'gemini', concurrency: 11, dailyLimit: 20, permissionMode: 'yolo', model: 3, claudePath: 7, codexPath: '', nodePath: '', codex: { permissionMode: 'manual', model: 1, sandbox: 'x' }, installHooks: 'yes', autoStart: 'off', codeMode: 'on', other: true },
        triage: { concurrency: 0, timeoutSeconds: 1.5 },
        sources: { github: { enabled: 'true', pollIntervalSeconds: 5 }, zoho: 'on' },
      }), PROVIDERS
    );

    expect(result).toEqual({
      errors: [
        'settings.extra is not a setting.',
        'sessions.dailyLimit is not a setting.',
        'sessions.other is not a setting.',
        'sessions.codex.sandbox is not a setting.',
        'sessions.provider must be one of claude, codex.',
        'sessions.concurrency must be a whole number from 1 to 10.',
        // Each provider's settings, in the order it declares them, follow the provider and concurrency.
        'sessions.model must be a string.',
        'sessions.permissionMode must be one of acceptEdits, auto, bypassPermissions, manual, dontAsk, plan.',
        'sessions.claudePath must be a path.',
        'sessions.codeMode must be true or false.',
        'sessions.codexPath must be a path.',
        'sessions.codex.model must be a string.',
        'sessions.codex.permissionMode must be one of auto, plan, dontAsk, bypassPermissions.',
        'sessions.nodePath must be a path.',
        'sessions.installHooks must be true or false.',
        'sessions.autoStart must be true or false.',
        'triage.concurrency must be a whole number of at least 1.',
        'triage.timeoutSeconds must be a whole number of at least 1.',
        "sources.github.enabled is not a setting; turn a source on and off in the list's header.",
        'sources.github.pollIntervalSeconds must be a whole number of at least 10.',
        'sources.zoho must be an object.',
      ],
    });
  });

  it('takes a sessions.nodePath with forward slashes, and refuses one a shell would split or that is not node', () => {
    const nodePath = (value: string) => parseSettings(JSON.stringify({ sessions: { nodePath: value } }), PROVIDERS);
    const refused = { errors: ['sessions.nodePath must be a path to node or node.exe with no spaces or shell characters.'] };

    expect(nodePath('C:\\nodejs\\node.exe')).toMatchObject({ settings: { sessions: { nodePath: 'C:/nodejs/node.exe' } } });
    expect(nodePath('/home/me/.nvm/versions/node/v24.18.0/bin/node')).toMatchObject({ settings: { sessions: { nodePath: '/home/me/.nvm/versions/node/v24.18.0/bin/node' } } });
    expect(nodePath('C:/Program Files/nodejs/node.exe')).toEqual(refused);
    expect(nodePath('/opt/node;rm/node')).toEqual(refused);
    expect(nodePath('$HOME/bin/node')).toEqual(refused);
    expect(nodePath('/usr/bin/bun')).toEqual(refused);
    expect(nodePath('/usr/bin/nodejs')).toEqual(refused);
  });

  it('takes a source\'s kind from its name unless it sets one, so one plugin can read several sources', () => {
    const result = parseSettings(JSON.stringify({ sources: { github: {}, 'widgets-dashboard': { kind: 'github' } } }), PROVIDERS);
    const sources = 'settings' in result ? result.settings.sources : {};

    expect(sources['github']?.kind).toBe('github');
    expect(sources['widgets-dashboard']).toMatchObject({ kind: 'github', options: {} });
  });

  it('rejects a source name that is not lowercase letters, digits and hyphens, or is a built-in source', () => {
    expect(parseSettings(JSON.stringify({ sources: { 'Widgets Dashboard': {}, schedule: {}, adhoc: { kind: 'github' }, kindless: { kind: 3 } } }), PROVIDERS)).toEqual({
      errors: [
        "sources.Widgets Dashboard: a source's name must be lowercase letters, digits and hyphens.",
        'sources.schedule: schedules are set under schedules.',
        'sources.adhoc: list its folder in Settings › Repositories.',
        'sources.kindless.kind must be a string.',
      ],
    });
  });

  it('rejects a section that is not an object', () => {
    expect(parseSettings('{"sessions":[]}', PROVIDERS)).toEqual({ errors: ['sessions must be an object.'] });
    expect(parseSettings('{"sessions":{"codex":"on"}}', PROVIDERS)).toEqual({ errors: ['sessions.codex must be an object.'] });
    expect(parseSettings('{"playbooks":[]}', PROVIDERS)).toEqual({ errors: ['playbooks must be an object.'] });
  });

  it('accepts playbooks without reading them, so an invalid playbook does not reject the file', () => {
    expect(parseSettings('{"playbooks":{"dev:x":{"reports":"done"}}}', PROVIDERS)).toEqual(parseSettings('{}', PROVIDERS));
  });

  describe('schedules', () => {
    const listed = [
      { name: 'widgets', folder: 'D:/git/widgets' },
      { name: 'research', folder: 'D:/git/research' },
      { name: 'r', folder: 'D:/r' },
    ];
    const schedules = (entries: Record<string, unknown>) => parseSettings(JSON.stringify({ repos: listed, schedules: entries }), PROVIDERS);

    it('reads daily, weekly, monthly and by-hand schedules, with the time in minutes after midnight', () => {
      expect(
        schedules({
          daily: { playbook: 'ops:a', repo: 'widgets', every: 'day', at: '00:00' },
          weekly: { playbook: 'ops:b', repo: 'widgets', every: 'week', day: 'fri', at: '12:30' },
          monthly: { playbook: 'ops:c', repo: 'research', every: 'month', day: 31, at: '23:59' },
          'by-hand': { playbook: 'ops:d', repo: 'research' },
        }),
      ).toEqual({
        settings: expect.objectContaining({
          schedules: {
            daily: { playbook: 'ops:a', repo: 'widgets', every: 'day', day: null, at: 0 },
            weekly: { playbook: 'ops:b', repo: 'widgets', every: 'week', day: 'fri', at: 750 },
            monthly: { playbook: 'ops:c', repo: 'research', every: 'month', day: 31, at: 1439 },
            'by-hand': { playbook: 'ops:d', repo: 'research', every: null, day: null, at: null },
          },
        }),
        warnings: [],
      });
    });

    it.each([
      ['a missing playbook and repository', {}, ['schedules.x.playbook must name a task playbook.', 'schedules.x.repo must name a repository in Settings › Repositories.']],
      ['an unknown key', { playbook: 'ops:a', repo: 'r', when: 'often' }, ['schedules.x.when is not a setting.']],
      ['an unknown period', { playbook: 'ops:a', repo: 'r', every: 'year', at: '09:00' }, ['schedules.x.every must be one of day, week, month.']],
      ['a weekly schedule without a day', { playbook: 'ops:a', repo: 'r', every: 'week', at: '09:00' }, ['schedules.x.day must be one of mon, tue, wed, thu, fri, sat, sun.']],
      ['a weekly schedule with a day number', { playbook: 'ops:a', repo: 'r', every: 'week', day: 5, at: '09:00' }, ['schedules.x.day must be a string.']],
      ['a weekly schedule with a misspelled day', { playbook: 'ops:a', repo: 'r', every: 'week', day: 'friday', at: '09:00' }, ['schedules.x.day must be one of mon, tue, wed, thu, fri, sat, sun.']],
      ['a monthly schedule without a day', { playbook: 'ops:a', repo: 'r', every: 'month', at: '09:00' }, ['schedules.x.day must be a whole number from 1 to 31.']],
      ['a monthly schedule on day 32', { playbook: 'ops:a', repo: 'r', every: 'month', day: 32, at: '09:00' }, ['schedules.x.day must be a whole number from 1 to 31.']],
      ['a daily schedule with a day', { playbook: 'ops:a', repo: 'r', every: 'day', day: 'mon', at: '09:00' }, ['schedules.x.day applies only to a weekly or monthly schedule.']],
      ['a schedule without a time', { playbook: 'ops:a', repo: 'r', every: 'day' }, ['schedules.x.at must be a time from 00:00 to 23:59, such as 09:00.']],
      ['a time past midnight', { playbook: 'ops:a', repo: 'r', every: 'day', at: '24:00' }, ['schedules.x.at must be a time from 00:00 to 23:59, such as 09:00.']],
      ['a time without a leading zero', { playbook: 'ops:a', repo: 'r', every: 'day', at: '9:00' }, ['schedules.x.at must be a time from 00:00 to 23:59, such as 09:00.']],
      ['a time on a by-hand schedule', { playbook: 'ops:a', repo: 'r', at: '09:00' }, ['schedules.x.at applies only with every.']],
    ])('refuses %s', (_name, entry, errors) => {
      expect(schedules({ x: entry })).toEqual({ errors });
    });

    it('refuses a name that is not lowercase letters, digits and hyphens, and a schedule that is not an object', () => {
      expect(schedules({ 'Self Review': { playbook: 'ops:a', repo: 'r' }, y: 'weekly' })).toEqual({
        errors: ["schedules.Self Review: a schedule's name must be lowercase letters, digits and hyphens.", 'schedules.y must be an object.', 'schedules.y.playbook must name a task playbook.', 'schedules.y.repo must name a repository in Settings › Repositories.'],
      });
    });
  });
});

describe('parseSettings issues', () => {
  it('gives each error the settings path it concerns, with the file as its scope', () => {
    const result = parseIssues(JSON.stringify({ extra: 1, web: [], triage: { concurrency: 0 }, sessions: { codex: { sandbox: 'x' } }, sources: { Bad: {}, gh: { repoRoot: 'D:/{owner}', enabled: true } }, schedules: { s: { every: 'week' } } }), PROVIDERS);

    expect(result).toEqual({
      errors: [
        { path: 'extra', message: 'settings.extra is not a setting.', scope: 'file' },
        { path: 'sessions.codex.sandbox', message: 'sessions.codex.sandbox is not a setting.', scope: 'file' },
        { path: 'triage.concurrency', message: 'triage.concurrency must be a whole number of at least 1.', scope: 'file' },
        { path: 'sources.Bad', message: "sources.Bad: a source's name must be lowercase letters, digits and hyphens.", scope: 'file' },
        { path: 'sources.gh.enabled', message: "sources.gh.enabled is not a setting; turn a source on and off in the list's header.", scope: 'file' },
        { path: 'sources.gh.repoRoot', message: 'sources.gh.repoRoot is no longer a setting; list its folder in Settings › Repositories.', scope: 'file' },
        { path: 'schedules.s.playbook', message: 'schedules.s.playbook must name a task playbook.', scope: 'file' },
        { path: 'schedules.s.repo', message: 'schedules.s.repo must name a repository in Settings › Repositories.', scope: 'file' },
        { path: 'schedules.s.day', message: 'schedules.s.day must be one of mon, tue, wed, thu, fri, sat, sun.', scope: 'file' },
        { path: 'schedules.s.at', message: 'schedules.s.at must be a time from 00:00 to 23:59, such as 09:00.', scope: 'file' },
        { path: 'web', message: 'web must be an object.', scope: 'file' },
      ],
    });
    expect(parseIssues('[]', PROVIDERS)).toEqual({ errors: [{ path: '', message: 'settings.json must contain an object.', scope: 'file' }] });
    expect(parseIssues('{', PROVIDERS)).toEqual({ errors: [{ path: '', message: expect.stringMatching(/^settings\.json is not valid JSON: /), scope: 'file' }] });
  });

  it("reads a provider's whole number, list and map fields by their type", () => {
    const typed: ProviderDeclarations = [
      [
        'acme',
        {
          ...STUB_PROVIDERS[0]![1],
          settings: {
            fields: [
              { key: 'acme.retries', label: 'Retries', type: 'integer', default: 3 },
              { key: 'acme.limit', label: 'Limit', type: 'integer' },
              { key: 'acme.hosts', label: 'Hosts', type: 'list', default: ['a.example'] },
              { key: 'acme.aliases', label: 'Aliases', type: 'map' },
            ],
            permissionModes: [],
            launch: { permissionMode: '', model: '' },
          },
        },
      ],
    ];
    const acme = (value: unknown) => {
      const result = parseIssues(JSON.stringify({ sessions: { acme: value } }), typed);

      return 'settings' in result ? (result.settings.sessions as unknown as { acme: unknown }).acme : result;
    };

    expect(acme({})).toEqual({ retries: 3, limit: 0, hosts: ['a.example'], aliases: {} });
    expect(acme({ retries: 5, limit: -2, hosts: ['b.example', 'c.example'], aliases: { o: 'opus' } })).toEqual({ retries: 5, limit: -2, hosts: ['b.example', 'c.example'], aliases: { o: 'opus' } });
    expect(acme({ retries: '5', limit: 1.5, hosts: 'b.example', aliases: { o: 1 } })).toEqual({
      errors: [
        { path: 'sessions.acme.retries', message: 'sessions.acme.retries must be a whole number.', scope: 'file' },
        { path: 'sessions.acme.limit', message: 'sessions.acme.limit must be a whole number.', scope: 'file' },
        { path: 'sessions.acme.hosts', message: 'sessions.acme.hosts must be a list of strings.', scope: 'file' },
        { path: 'sessions.acme.aliases', message: 'sessions.acme.aliases must be an object of strings.', scope: 'file' },
      ],
    });
  });

  it("refuses a provider's whole number outside the range it declares, and takes one inside it", () => {
    const ranged: ProviderDeclarations = [
      [
        'acme',
        {
          ...STUB_PROVIDERS[0]![1],
          settings: {
            fields: [
              { key: 'acme.retries', label: 'Retries', type: 'integer', default: 3, min: 1, max: 5 },
              { key: 'acme.wait', label: 'Wait', type: 'integer', default: 30, min: 10, unit: 's' },
            ],
            permissionModes: [],
            launch: { permissionMode: '', model: '' },
          },
        },
      ],
    ];
    const acme = (value: unknown) => parseSettings(JSON.stringify({ sessions: { acme: value } }), ranged);

    expect(acme({ retries: 5, wait: 10 })).toMatchObject({ settings: { sessions: { acme: { retries: 5, wait: 10 } } } });
    expect(acme({ retries: 6, wait: 9 })).toEqual({ errors: ['sessions.acme.retries must be a whole number from 1 to 5.', 'sessions.acme.wait must be a whole number of at least 10.'] });
    expect(acme({ retries: 0 })).toEqual({ errors: ['sessions.acme.retries must be a whole number from 1 to 5.'] });
  });
});
