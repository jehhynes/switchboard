import { BUILT_IN_PLUGINS } from '../../test/sourcePlugins.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Issue, SourcePlugin } from '@switchboard/core';
import { checkErrors, loadConfig } from '../config.js';
import { PluginRegistry } from '../../sources/plugins.js';
import { BUILT_IN_PROVIDERS } from '../../test/providers.js';
import { LINK_KINDS } from '../../test/linkKinds.js';
import { tempHome } from '../../test/helpers.js';

/**
 * What each source kind made of its own keys before kinds declared their settings as one parse: the values each source loaded with or the
 * error that kept it from loading, and each check issue, whose path decides the field Settings shows it on.
 */
const RECORDED = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'source-kind-settings.json'), 'utf8')) as Record<string, { load: unknown; check: Issue[] }>;

const GITHUB = { repo: 'acme/widgets', labels: { 'acme/dash': 'dash' }, logins: ['me'], project: { owner: 'acme', number: 3 }, assignedStatuses: ['Dev'] };
const ZOHO = { orgId: '700000001', agentId: '8000000000000000001', tokenCommand: 'bash ~/token.sh', scopeField: 'cf_tier', scopeValue: 'Tier 2' };
const FORUM_OPTIONS = { userId: '7', limit: 20 };
const REPORT = { description: 'Write the report', template: 'Write the report.' };
const SCHEDULE = { playbook: 'ops:report', repoRoot: 'D:/work', every: 'day', at: '09:00' };

const without = (options: Record<string, unknown>, key: string) => Object.fromEntries(Object.entries(options).filter(([name]) => name !== key));

/** Each case's settings.json: every source kind valid, then with a required key missing, a value of the wrong type, and a key it does not have. */
const CASES: Record<string, Record<string, unknown>> = {
  'github valid': { sources: { github: GITHUB } },
  'github missing logins': { sources: { github: without(GITHUB, 'logins') } },
  'github maxPages not a number': { sources: { github: { ...GITHUB, maxPages: 'five' } } },
  'github unknown key': { sources: { github: { ...GITHUB, token: 'x' } } },
  'zoho valid': { sources: { zoho: ZOHO } },
  'zoho missing agentId': { sources: { zoho: without(ZOHO, 'agentId') } },
  'zoho poolTeams not a list': { sources: { zoho: { ...ZOHO, poolTeams: 'Support' } } },
  'zoho unknown key': { sources: { zoho: { ...ZOHO, credentialsPath: 'x' } } },
  'adhoc valid': { sources: { adhoc: { repoRoot: 'D:/work' } } },
  'adhoc without repoRoot, which it does not need': { sources: { adhoc: {} } },
  'adhoc repoRoot not text': { sources: { adhoc: { repoRoot: 5 } } },
  'adhoc unknown key': { sources: { adhoc: { repoRoot: 'D:/work', folder: 'x' } } },
  'schedule valid': { schedules: { daily: SCHEDULE }, playbooks: { 'ops:report': REPORT } },
  'schedule missing playbook': { schedules: { daily: without(SCHEDULE, 'playbook') }, playbooks: { 'ops:report': REPORT } },
  'schedule at not text': { schedules: { daily: { ...SCHEDULE, at: 9 } }, playbooks: { 'ops:report': REPORT } },
  'schedule unknown key': { schedules: { daily: { ...SCHEDULE, hour: 9 } }, playbooks: { 'ops:report': REPORT } },
  'message-alone plugin valid': { plugins: ['D:/plugins/forum.js'], sources: { forum: FORUM_OPTIONS } },
  'message-alone plugin missing userId': { plugins: ['D:/plugins/forum.js'], sources: { forum: without(FORUM_OPTIONS, 'userId') } },
  'message-alone plugin limit not a number': { plugins: ['D:/plugins/forum.js'], sources: { forum: { ...FORUM_OPTIONS, limit: 'many' } } },
};

/** Why a forum source's keys are invalid, as a message alone, which Settings placed at the declared field it names. */
const forumError = (options: Record<string, unknown>, name: string): string | null =>
  typeof options['userId'] !== 'string'
    ? `sources.${name}.userId must be set.`
    : options['limit'] !== undefined && !Number.isInteger(options['limit'])
      ? `sources.${name}.limit must be a whole number.`
      : null;

/** A plugin module's source kind whose check gives a message alone. */
const FORUM: SourcePlugin = {
  kind: 'forum',
  label: 'Forum',
  fields: [
    { key: 'userId', label: 'User ID', type: 'text' },
    { key: 'limit', label: 'Limit', type: 'integer', default: 10 },
  ],
  optionsError: forumError,
  create: (name, settings) => {
    const error = forumError(settings.options, name);
    const config = { userId: settings.options['userId'], limit: settings.options['limit'] ?? 10 };

    return error === null ? { source: { name, config, poll: async () => ({ tickets: [] }), context: async () => ({ context: '' }) } as never } : { error };
  },
};

let temp: ReturnType<typeof tempHome>;

beforeEach(() => {
  temp = tempHome();
});

afterEach(() => {
  temp.remove();
});

/** A loaded source as JSON: its name and the options it read, with a pattern as its source text, or the error the sources service shows. */
const loaded = (made: { source: unknown } | { error: string } | null): unknown =>
  made === null ? null : 'error' in made ? { error: made.error } : JSON.parse(JSON.stringify({ name: (made.source as { name: string }).name, config: (made.source as { config: unknown }).config }, (_key, value: unknown) => (value instanceof RegExp ? value.source : value)));

describe('source kinds’ own keys', () => {
  it.each(Object.keys(CASES))('%s: loads the recorded values and gives the recorded issues at the recorded paths', async (name) => {
    const value = CASES[name]!;
    const dir = join(temp.home, '.switchboard');
    const registry = new PluginRegistry(temp.home, async () => ({ default: FORUM }), BUILT_IN_PLUGINS);
    const plugins = await registry.use((value['plugins'] as string[] | undefined) ?? []);

    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'settings.json'), JSON.stringify(value));

    const config = loadConfig(dir, BUILT_IN_PROVIDERS, undefined, {}, plugins);
    const sources = Object.fromEntries(Object.entries(config.settings.sources).map(([source, settings]) => [source, loaded(registry.makeSource(source, settings, LINK_KINDS))]));
    const load = { settingsError: config.settingsError, sources, adhoc: config.settings.adhoc, schedules: config.settings.schedules };
    const enabled = new Set(Object.keys((value['sources'] as object | undefined) ?? {}));

    expect({ load, check: checkErrors(value, BUILT_IN_PROVIDERS, enabled, {}, plugins) }).toEqual(RECORDED[name]);
  });

  it('records every case', () => {
    expect(Object.keys(RECORDED)).toEqual(Object.keys(CASES));
  });
});
