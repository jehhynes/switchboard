import { BUILT_IN_PLUGINS } from '../../test/sourcePlugins.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { Issue } from '@switchboard/shared/settings/issue';
import type { SourcePlugin } from '@switchboard/domain/contract/source';
import { checkErrors, loadConfig, sourceIssues } from '../config.js';
import { BUILT_IN_PROVIDERS } from '../../test/providers.js';
import { pluginSet } from '../../sources/plugins.js';
import { tempHome } from '../../test/helpers.js';

/**
 * settings.json files, and what the server made of each before its issues carried paths and scopes: the loaded values, warnings and errors, each
 * check error's message, and the sources whose own keys disable them. The paths and scopes were added from the server that gives them; the page's
 * tests place the same issues on the fields the messages were placed on before.
 */
const CASES = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'settings-issues.json'), 'utf8')) as Array<{
  name: string;
  value?: unknown;
  text?: string;
  plugins?: 'forum' | 'broken';
  recorded?: Record<string, string>;
  load: { settings: unknown; settingsError: string | null; settingsWarnings: string[]; playbooks: unknown[]; playbookErrors: unknown[] };
  check: Issue[] | null;
  disabled: Array<Issue & { name: string }>;
}>;

/** A plugin source kind that needs a board and a limit that is a number. */
const FORUM: SourcePlugin = {
  kind: 'forum',
  label: 'Forum',
  settings: {
    fields: [
      { key: 'board', label: 'Board', type: 'text' },
      { key: 'limit', label: 'Limit', type: 'integer' },
    ],
    parse: (options) =>
      typeof options['board'] !== 'string'
        ? { value: null, issues: [{ path: 'board', text: 'must be set.' }] }
        : options['limit'] !== undefined && typeof options['limit'] !== 'number'
          ? { value: null, issues: [{ path: 'limit', text: 'must be a number.' }] }
          : { value: options, issues: [] },
  },
  create: () => {
    throw new Error('not built in this test');
  },
};

const PLUGINS = {
  forum: () => pluginSet([['D:/plugins/forum.js', { plugin: FORUM }]], BUILT_IN_PLUGINS),
  broken: () => pluginSet([['D:/plugins/forum.js', { error: 'it could not be loaded: Cannot find module.' }]], BUILT_IN_PLUGINS),
};

let temp: ReturnType<typeof tempHome>;

beforeEach(() => {
  temp = tempHome();
});

afterEach(() => {
  temp.remove();
});

describe('settings.json issues with their paths and scopes', () => {
  it.each(CASES.map((entry) => [entry.name, entry]))('gives %s the recorded values, warnings, disabled sources and issues', (_name, entry) => {
    const dir = join(temp.home, '.switchboard');
    const plugins = entry.plugins === undefined ? pluginSet(undefined, BUILT_IN_PLUGINS) : PLUGINS[entry.plugins]();
    const recorded = entry.recorded ?? {};

    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'settings.json'), entry.text ?? JSON.stringify(entry.value, null, 2));

    const loaded = loadConfig(dir, BUILT_IN_PROVIDERS, undefined, recorded, plugins);
    const disabled = Object.entries(loaded.settings.sources).flatMap(([name, source]) => (name === 'adhoc' ? [] : sourceIssues(name, source.kind, source.options, plugins).map((issue) => ({ name, ...issue }))));

    expect({ settings: loaded.settings, settingsError: loaded.settingsError, settingsWarnings: loaded.settingsWarnings, playbooks: [...loaded.playbooks.values()], playbookErrors: loaded.playbookErrors }).toEqual(entry.load);
    expect(disabled).toEqual(entry.disabled);

    if (entry.value !== undefined) {
      const sources = (entry.value as { sources?: unknown }).sources;
      const enabled = new Set(typeof sources === 'object' && sources !== null && !Array.isArray(sources) ? Object.keys(sources) : []);

      expect(checkErrors(entry.value, BUILT_IN_PROVIDERS, enabled, recorded, plugins)).toEqual(entry.check);
    }
  });

  it('records each error scope and multiple rejected files', () => {
    const scopes = new Set(CASES.flatMap((entry) => (entry.check ?? []).map((issue) => issue.scope)));

    expect([...scopes].sort()).toEqual(['file', 'playbook', 'source']);
    expect(CASES.filter((entry) => entry.load.settingsError !== null).length).toBeGreaterThan(10);
    expect(CASES.filter((entry) => entry.disabled.length > 0).length).toBeGreaterThan(3);
  });
});
