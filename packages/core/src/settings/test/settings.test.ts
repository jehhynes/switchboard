import { describe, expect, it } from 'vitest';
import { parseSettings as parseIssues } from '../settings.js';
import type { ProviderDeclarations } from '../../providers/provider.js';
import { PROVIDERS, STUB_PROVIDERS } from '../../providers/test/providers.js';

/** The parse with each issue as its message, as most of these tests read it; the paths and scopes have tests of their own. */
function parseSettings(text: string, providers: ProviderDeclarations) {
  const result = parseIssues(text, providers);

  return 'errors' in result ? { errors: result.errors.map((issue) => issue.message) } : { ...result, warnings: result.warnings.map((issue) => issue.message) };
}

describe('parseSettings', () => {
  it('reads the settings each registered provider declares by their type, and takes the first provider as the default agent', () => {
    const sessions = (value: unknown) => {
      const result = parseSettings(JSON.stringify({ sessions: value }), STUB_PROVIDERS);

      return 'settings' in result ? result.settings.sessions : result;
    };

    expect(sessions({})).toEqual({ provider: 'acme', concurrency: 2, acmePath: 'acme', acme: { mode: 'careful', fast: false, model: '' }, betaMode: 'careful', nodePath: 'node', installHooks: true });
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
        sessions: { provider: 'claude', concurrency: 2, permissionMode: 'auto', model: '', claudePath: 'claude', codexPath: 'codex', nodePath: 'node', codex: { permissionMode: 'auto', model: '' }, installHooks: true, codeMode: false },
        triage: { model: '', concurrency: 2, timeoutSeconds: 180 },
        sources: {},
        adhoc: { repoRoot: '', order: 0 },
        schedules: {},
        alerts: { surface: 'auto' },
        voice: { briefReplies: false, needsYouSound: true },
        web: { port: 47616, iframeBrowser: false, remoteHosts: [], remoteLogins: [], tailscale: false, diffLayout: 'auto', diffWrap: 'auto', messageTimes: false },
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
        sessions: { provider: 'codex', concurrency: 10, permissionMode: 'acceptEdits', model: 'opus', claudePath: '/opt/claude/bin/claude', codexPath: '/opt/codex/bin/codex', nodePath: 'C:/nodejs/node.exe', codex: { permissionMode: 'plan', model: 'gpt-6' }, installHooks: false, codeMode: true },
        triage: { model: 'claude-sonnet-5', concurrency: 1, timeoutSeconds: 60 },
        sources: {
          github: { pollIntervalSeconds: 300, repoRoot: 'D:/git/widgets', triagePlaybook: 'triage:github', setupPrompt: '/init-worktree {{ticket.sourceKey}}', repo: 'acme/widgets', logins: ['work-login'] },
        },
        alerts: { surface: 'web' },
        voice: { briefReplies: true, needsYouSound: false },
        web: { port: 0, iframeBrowser: true, remoteHosts: ['PC.tailnet.ts.net', 'pc.tailnet.ts.net '], remoteLogins: ['Alex@Example.com'], tailscale: true, diffLayout: 'stacked', diffWrap: 'off', messageTimes: true },
      }), PROVIDERS
    );

    expect(result).toEqual({
      settings: {
        plugins: ['~/plugins/forum.js', 'D:/plugins/desk.js', '/opt/plugins/desk.js'],
        sessions: { provider: 'codex', concurrency: 10, permissionMode: 'acceptEdits', model: 'opus', claudePath: '/opt/claude/bin/claude', codexPath: '/opt/codex/bin/codex', nodePath: 'C:/nodejs/node.exe', codex: { permissionMode: 'plan', model: 'gpt-6' }, installHooks: false, codeMode: true },
        triage: { model: 'claude-sonnet-5', concurrency: 1, timeoutSeconds: 60 },
        sources: {
          github: {
            kind: 'github',
            pollIntervalSeconds: 300,
            repoRoot: 'D:/git/widgets',
            triagePlaybook: 'triage:github',
            setupPrompt: '/init-worktree {{ticket.sourceKey}}',
            namespace: '',
            options: { repo: 'acme/widgets', logins: ['work-login'] },
          },
        },
        adhoc: { repoRoot: '', order: 0 },
        schedules: {},
        alerts: { surface: 'web' },
        voice: { briefReplies: true, needsYouSound: false },
        web: { port: 0, iframeBrowser: true, remoteHosts: ['pc.tailnet.ts.net'], remoteLogins: ['alex@example.com'], tailscale: true, diffLayout: 'stacked', diffWrap: 'off', messageTimes: true },
      },
      warnings: [],
    });
  });

  it('reads voice.briefReplies, off by default, and the voice.expandReplies it replaced as its inverse while briefReplies is absent', () => {
    const brief = (voice: Record<string, unknown>) => {
      const result = parseSettings(JSON.stringify({ voice }), PROVIDERS);

      return 'settings' in result ? result.settings.voice.briefReplies : result.errors;
    };

    expect(brief({})).toBe(false);
    expect(brief({ briefReplies: true })).toBe(true);
    expect(brief({ expandReplies: false })).toBe(true);
    expect(brief({ expandReplies: true })).toBe(false);
    // briefReplies wins over the old key once it is written.
    expect(brief({ expandReplies: false, briefReplies: false })).toBe(false);
    expect(brief({ briefReplies: 'yes' })).toEqual(['voice.briefReplies must be true or false.']);
    expect(brief({ expandReplies: 1 })).toEqual(['voice.expandReplies must be true or false.']);
  });

  it('refuses a web port outside 0 to 65535 and other web keys', () => {
    expect(parseSettings('{"web":{"port":65536,"host":"0.0.0.0"}}', PROVIDERS)).toEqual({ errors: ['web.host is not a setting.', 'web.port must be a whole number from 0 to 65535.'] });
    expect(parseSettings('{"web":{"port":1.5}}', PROVIDERS)).toEqual({ errors: ['web.port must be a whole number from 0 to 65535.'] });
    expect(parseSettings('{"web":{"iframeBrowser":"yes"}}', PROVIDERS)).toEqual({ errors: ['web.iframeBrowser must be true or false.'] });
    expect(parseSettings('{"web":{"diffLayout":"inline","diffWrap":true}}', PROVIDERS)).toEqual({ errors: ['web.diffLayout must be one of auto, split, stacked.', 'web.diffWrap must be a string.'] });
    expect(parseSettings('{"web":{"messageTimes":1}}', PROVIDERS)).toEqual({ errors: ['web.messageTimes must be true or false.'] });
  });

  it('refuses a remote host with a port, a scheme, an IP address or one label, a login with spaces, and a tailscale that is not true or false', () => {
    const hosts = 'web.remoteHosts must be a list of host names such as pc.tailnet.ts.net, without a port.';

    for (const host of ['pc.tailnet.ts.net:443', 'https://pc.tailnet.ts.net', '100.64.0.1', 'localhost', '', '*.ts.net', 'pc..ts.net']) {
      expect(parseSettings(JSON.stringify({ web: { remoteHosts: [host] } }), PROVIDERS)).toEqual({ errors: [hosts] });
    }

    expect(parseSettings('{"web":{"remoteHosts":"pc.tailnet.ts.net"}}', PROVIDERS)).toEqual({ errors: [hosts] });
    expect(parseSettings('{"web":{"remoteLogins":["alex example"]}}', PROVIDERS)).toEqual({ errors: ['web.remoteLogins must be a list of logins without spaces.'] });
    expect(parseSettings('{"web":{"tailscale":"yes"}}', PROVIDERS)).toEqual({ errors: ['web.tailscale must be true or false.'] });
  });

  it('refuses voice values that are not true or false, and other voice keys', () => {
    expect(parseSettings('{"voice":{"needsYouSound":"yes","mic":true}}', PROVIDERS)).toEqual({ errors: ['voice.mic is not a setting.', 'voice.needsYouSound must be true or false.'] });
  });

  it('loads each retired setting with a warning and no error, whatever its value, and alerts.surface dock as auto', () => {
    const loaded = (value: unknown) => {
      const result = parseSettings(JSON.stringify(value), PROVIDERS);

      return 'errors' in result ? result : { warnings: result.warnings, surface: result.settings.alerts.surface, settings: result.settings };
    };
    const unused = (path: string) => `${path} is no longer used and can be removed.`;

    expect(loaded({ dock: { openVSCode: 'review' } })).toMatchObject({ warnings: [unused('dock.openVSCode')] });
    expect(loaded({ dock: { openTerminal: 'auto' } })).toMatchObject({ warnings: [unused('dock.openTerminal')] });
    expect(loaded({ dock: { openIn: 'web' } })).toMatchObject({ warnings: [unused('dock.openIn')] });
    expect(loaded({ dock: { openVSCode: 'never', openTerminal: 'native', width: 3 } })).toMatchObject({ warnings: [unused('dock.openVSCode'), unused('dock.openTerminal'), unused('dock.width')] });
    expect(loaded({ dock: {} })).toMatchObject({ warnings: [unused('dock')] });
    expect(loaded({ dock: 'review' })).toMatchObject({ warnings: [unused('dock')] });
    expect(loaded({ web: { chromePane: true } })).toMatchObject({ warnings: [unused('web.chromePane')] });
    // Spoken replies, spoken alerts, personas and the server's dictation were removed; their settings load with any value.
    const retired = ['voice', 'style', 'speed', 'expressive', 'outputDevice', 'halfDuplexTailMs', 'duplex', 'personas', 'playbookPersonas', 'spokenAlerts', 'alertOn', 'alertAnswerSeconds', 'operatorName', 'enabled', 'awayMinutes', 'micIdleMinutes', 'endPauseMs', 'inputDevice', 'matchThreshold', 'pitchLowFactor', 'pitchMinLowShare', 'roomHold', 'roomHoldSeconds'];
    expect(loaded({ voice: { ...Object.fromEntries(retired.map((key, index) => [key, index % 2 === 0 ? 'x' : -1])), needsYouSound: false } })).toMatchObject({
      warnings: retired.map((key) => unused(`voice.${key}`)),
      settings: { voice: { briefReplies: false, needsYouSound: false } },
    });
    expect(loaded({ alerts: { surface: 'dock' } })).toEqual(expect.objectContaining({ warnings: ['alerts.surface dock is no longer used and can be removed; it now works as auto.'], surface: 'auto' }));
    expect(loaded({ alerts: { surface: 'system' } })).toMatchObject({ warnings: [], surface: 'system' });
    // A retired setting leaves the rest as it would be without it.
    expect((loaded({ dock: { openIn: 'web' }, web: { chromePane: true, port: 0 } }) as { settings: unknown }).settings).toEqual((loaded({ web: { port: 0 } }) as { settings: unknown }).settings);
    // Another file's error still rejects it.
    expect(parseSettings('{"dock":{"openIn":"web"},"alerts":{"surface":"both"}}', PROVIDERS)).toEqual({ errors: ['alerts.surface must be one of auto, web, system.'] });
  });

  it('refuses an alerts.surface outside its choices, and other alerts keys', () => {
    expect(parseSettings('{"alerts":{"surface":"both","sound":true}}', PROVIDERS)).toEqual({ errors: ['alerts.sound is not a setting.', 'alerts.surface must be one of auto, web, system.'] });
    expect(parseSettings('{"alerts":"web"}', PROVIDERS)).toMatchObject({ errors: [expect.stringContaining('alerts')] });
  });

  it('fills defaults for a source that sets nothing', () => {
    expect(parseSettings('{"sources":{"forum":{}}}', PROVIDERS)).toEqual({
      settings: expect.objectContaining({
        sources: { forum: { kind: 'forum', pollIntervalSeconds: 300, repoRoot: '', triagePlaybook: '', setupPrompt: '', namespace: '', options: {} } },
      }),
      warnings: [],
    });
  });

  it("keeps only the ad-hoc repo root of sources.adhoc, outside the configured sources, and checks its other keys as a source's (PRD R3)", () => {
    const parsed = parseSettings(JSON.stringify({ sources: { github: {}, adhoc: { repoRoot: 'D:/scratch', explorerFolders: ['out'] } } }), PROVIDERS);

    expect('settings' in parsed && [Object.keys(parsed.settings.sources), parsed.settings.adhoc]).toEqual([['github'], { repoRoot: 'D:/scratch', order: 1 }]);
    expect(parseSettings(JSON.stringify({ sources: { adhoc: { repoRoot: 'D:/scratch' }, github: {} } }), PROVIDERS)).toMatchObject({ settings: { adhoc: { repoRoot: 'D:/scratch', order: 0 } } });
    expect(parseSettings(JSON.stringify({ sources: { adhoc: {} } }), PROVIDERS)).toMatchObject({ settings: { sources: {}, adhoc: { repoRoot: '', order: 0 } } });
    expect(parseSettings(JSON.stringify({ sources: { adhoc: { repoRoot: 'D:/scratch', pollIntervalSeconds: 5, enabled: true } } }), PROVIDERS)).toEqual({
      errors: ["sources.adhoc.enabled is not a setting; turn a source on and off in the list's header.", 'sources.adhoc.pollIntervalSeconds must be a whole number of at least 10.'],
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
        sessions: { provider: 'gemini', concurrency: 11, dailyLimit: 20, permissionMode: 'yolo', model: 3, claudePath: 7, codexPath: '', nodePath: '', codex: { permissionMode: 'manual', model: 1, sandbox: 'x' }, installHooks: 'yes', codeMode: 'on', other: true },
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

  it('takes a source\'s kind from its name unless it sets one, so one plugin can read several sources (PRD R3)', () => {
    const result = parseSettings(JSON.stringify({ sources: { github: {}, 'widgets-dashboard': { kind: 'github' } } }), PROVIDERS);
    const sources = 'settings' in result ? result.settings.sources : {};

    expect(sources['github']?.kind).toBe('github');
    expect(sources['widgets-dashboard']).toMatchObject({ kind: 'github', options: {} });
  });

  it("takes {name} and {owner} in a source's repo root once each, {owner} only with {name}, and neither in ad-hoc's or a schedule's (PRD R16)", () => {
    const sources = (repoRoot: string) => parseSettings(JSON.stringify({ sources: { github: { repoRoot } } }), PROVIDERS);

    expect(sources('D:/git/{owner}/{name}')).toMatchObject({ settings: { sources: { github: { repoRoot: 'D:/git/{owner}/{name}' } } } });
    expect(sources('D:/{name}/{name}')).toEqual({ errors: ['sources.github.repoRoot may hold {name} and {owner} at most once each.'] });
    expect(sources('D:/git/{owner}')).toEqual({ errors: ['sources.github.repoRoot holds {owner} without {name}.'] });
    expect(parseSettings(JSON.stringify({ sources: { adhoc: { repoRoot: 'D:/git/{name}' } } }), PROVIDERS)).toEqual({ errors: ['sources.adhoc.repoRoot names one folder and cannot hold {name} or {owner}.'] });
    expect(parseSettings(JSON.stringify({ schedules: { nightly: { playbook: 'ops:x', repoRoot: 'D:/{owner}' } } }), PROVIDERS)).toEqual({ errors: ['schedules.nightly.repoRoot names one folder and cannot hold {name} or {owner}.'] });
  });

  it('rejects a source name that is not lowercase letters, digits and hyphens, or is schedule, and a kind on adhoc', () => {
    expect(parseSettings(JSON.stringify({ sources: { 'Widgets Dashboard': {}, schedule: {}, adhoc: { kind: 'github' }, kindless: { kind: 3 } } }), PROVIDERS)).toEqual({
      errors: [
        "sources.Widgets Dashboard: a source's name must be lowercase letters, digits and hyphens.",
        'sources.schedule: schedules are set under schedules.',
        'sources.adhoc.kind is not a setting; adhoc holds only the ad-hoc repo root.',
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

  describe('schedules (PRD R82)', () => {
    const schedules = (entries: Record<string, unknown>) => parseSettings(JSON.stringify({ schedules: entries }), PROVIDERS);

    it('reads daily, weekly, monthly and by-hand schedules, with the time in minutes after midnight', () => {
      expect(
        schedules({
          daily: { playbook: 'ops:a', repoRoot: 'D:/git/widgets', every: 'day', at: '00:00' },
          weekly: { playbook: 'ops:b', repoRoot: 'D:/git/widgets', every: 'week', day: 'fri', at: '12:30' },
          monthly: { playbook: 'ops:c', repoRoot: 'D:/git/research', every: 'month', day: 31, at: '23:59' },
          'by-hand': { playbook: 'ops:d', repoRoot: 'C:/Users/me/.claude' },
        }),
      ).toEqual({
        settings: expect.objectContaining({
          schedules: {
            daily: { playbook: 'ops:a', repoRoot: 'D:/git/widgets', every: 'day', day: null, at: 0 },
            weekly: { playbook: 'ops:b', repoRoot: 'D:/git/widgets', every: 'week', day: 'fri', at: 750 },
            monthly: { playbook: 'ops:c', repoRoot: 'D:/git/research', every: 'month', day: 31, at: 1439 },
            'by-hand': { playbook: 'ops:d', repoRoot: 'C:/Users/me/.claude', every: null, day: null, at: null },
          },
        }),
        warnings: [],
      });
    });

    it.each([
      ['a missing playbook and repo root', {}, ['schedules.x.playbook must name a task playbook.', 'schedules.x.repoRoot must be set.']],
      ['an unknown key', { playbook: 'ops:a', repoRoot: 'D:/r', when: 'often' }, ['schedules.x.when is not a setting.']],
      ['an unknown period', { playbook: 'ops:a', repoRoot: 'D:/r', every: 'year', at: '09:00' }, ['schedules.x.every must be one of day, week, month.']],
      ['a weekly schedule without a day', { playbook: 'ops:a', repoRoot: 'D:/r', every: 'week', at: '09:00' }, ['schedules.x.day must be one of mon, tue, wed, thu, fri, sat, sun.']],
      ['a weekly schedule with a day number', { playbook: 'ops:a', repoRoot: 'D:/r', every: 'week', day: 5, at: '09:00' }, ['schedules.x.day must be a string.']],
      ['a weekly schedule with a misspelled day', { playbook: 'ops:a', repoRoot: 'D:/r', every: 'week', day: 'friday', at: '09:00' }, ['schedules.x.day must be one of mon, tue, wed, thu, fri, sat, sun.']],
      ['a monthly schedule without a day', { playbook: 'ops:a', repoRoot: 'D:/r', every: 'month', at: '09:00' }, ['schedules.x.day must be a whole number from 1 to 31.']],
      ['a monthly schedule on day 32', { playbook: 'ops:a', repoRoot: 'D:/r', every: 'month', day: 32, at: '09:00' }, ['schedules.x.day must be a whole number from 1 to 31.']],
      ['a daily schedule with a day', { playbook: 'ops:a', repoRoot: 'D:/r', every: 'day', day: 'mon', at: '09:00' }, ['schedules.x.day applies only to a weekly or monthly schedule.']],
      ['a schedule without a time', { playbook: 'ops:a', repoRoot: 'D:/r', every: 'day' }, ['schedules.x.at must be a time from 00:00 to 23:59, such as 09:00.']],
      ['a time past midnight', { playbook: 'ops:a', repoRoot: 'D:/r', every: 'day', at: '24:00' }, ['schedules.x.at must be a time from 00:00 to 23:59, such as 09:00.']],
      ['a time without a leading zero', { playbook: 'ops:a', repoRoot: 'D:/r', every: 'day', at: '9:00' }, ['schedules.x.at must be a time from 00:00 to 23:59, such as 09:00.']],
      ['a time on a by-hand schedule', { playbook: 'ops:a', repoRoot: 'D:/r', at: '09:00' }, ['schedules.x.at applies only with every.']],
    ])('refuses %s', (_name, entry, errors) => {
      expect(schedules({ x: entry })).toEqual({ errors });
    });

    it('refuses a name that is not lowercase letters, digits and hyphens, and a schedule that is not an object', () => {
      expect(schedules({ 'Self Review': { playbook: 'ops:a', repoRoot: 'D:/r' }, y: 'weekly' })).toEqual({
        errors: ["schedules.Self Review: a schedule's name must be lowercase letters, digits and hyphens.", 'schedules.y must be an object.', 'schedules.y.playbook must name a task playbook.', 'schedules.y.repoRoot must be set.'],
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
        { path: 'sources.gh.repoRoot', message: 'sources.gh.repoRoot holds {owner} without {name}.', scope: 'file' },
        { path: 'schedules.s.playbook', message: 'schedules.s.playbook must name a task playbook.', scope: 'file' },
        { path: 'schedules.s.repoRoot', message: 'schedules.s.repoRoot must be set.', scope: 'file' },
        { path: 'schedules.s.day', message: 'schedules.s.day must be one of mon, tue, wed, thu, fri, sat, sun.', scope: 'file' },
        { path: 'schedules.s.at', message: 'schedules.s.at must be a time from 00:00 to 23:59, such as 09:00.', scope: 'file' },
        { path: 'web', message: 'web must be an object.', scope: 'file' },
      ],
    });
    expect(parseIssues('[]', PROVIDERS)).toEqual({ errors: [{ path: '', message: 'settings.json must contain an object.', scope: 'file' }] });
    expect(parseIssues('{', PROVIDERS)).toEqual({ errors: [{ path: '', message: expect.stringMatching(/^settings\.json is not valid JSON: /), scope: 'file' }] });
  });

  it('gives each retired setting a warning at its path', () => {
    expect(parseIssues(JSON.stringify({ dock: {}, voice: { speed: 2 }, alerts: { surface: 'dock' } }), PROVIDERS)).toMatchObject({
      warnings: [
        { path: 'dock', message: 'dock is no longer used and can be removed.', scope: 'warning' },
        { path: 'voice.speed', message: 'voice.speed is no longer used and can be removed.', scope: 'warning' },
        { path: 'alerts.surface', message: 'alerts.surface dock is no longer used and can be removed; it now works as auto.', scope: 'warning' },
      ],
    });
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
