import { BUILT_IN_PLUGINS } from '../../test/sourcePlugins.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { settingsWarnings } from '@switchboard/core';
import type { Issue, SourcePlugin } from '@switchboard/core';
import { checkErrors, loadConfig, sourceOptionsError } from '../config.js';
import { BUILT_IN_PROVIDERS } from '../../runtime.js';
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
  warnings: Issue[] | null;
  disabled: Array<Issue & { name: string }>;
}>;

/** A plugin source kind whose check gives a message alone for a missing board and names the key of a limit that is not a number. */
const FORUM: SourcePlugin = {
  kind: 'forum',
  label: 'Forum',
  fields: [
    { key: 'board', label: 'Board', type: 'text' },
    { key: 'limit', label: 'Limit', type: 'integer' },
  ],
  optionsError: (options, name) =>
    typeof options['board'] !== 'string' ? `sources.${name}.board must be set.` : options['limit'] !== undefined && typeof options['limit'] !== 'number' ? { key: 'limit', message: `sources.${name}.limit must be a number.` } : null,
  create: () => ({ error: 'not built in this test' }),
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
    const disabled = Object.entries(loaded.settings.sources).flatMap(([name, source]) => {
      const issue = name === 'adhoc' ? null : sourceOptionsError(name, source.kind, source.options, plugins);

      return issue === null ? [] : [{ name, ...issue }];
    });

    expect({ settings: loaded.settings, settingsError: loaded.settingsError, settingsWarnings: loaded.settingsWarnings, playbooks: [...loaded.playbooks.values()], playbookErrors: loaded.playbookErrors }).toEqual(entry.load);
    expect(disabled).toEqual(entry.disabled);

    if (entry.value !== undefined) {
      const sources = (entry.value as { sources?: unknown }).sources;
      const enabled = new Set(typeof sources === 'object' && sources !== null && !Array.isArray(sources) ? Object.keys(sources) : []);

      expect(checkErrors(entry.value, BUILT_IN_PROVIDERS, enabled, recorded, plugins)).toEqual(entry.check);
      expect(settingsWarnings(entry.value)).toEqual(entry.warnings);
    }
  });

  it('records each scope and a rejected file of every kind', () => {
    const scopes = new Set(CASES.flatMap((entry) => [...(entry.check ?? []), ...(entry.warnings ?? [])].map((issue) => issue.scope)));

    expect([...scopes].sort()).toEqual(['file', 'playbook', 'source', 'warning']);
    expect(CASES.filter((entry) => entry.load.settingsError !== null).length).toBeGreaterThan(10);
    expect(CASES.filter((entry) => entry.disabled.length > 0).length).toBeGreaterThan(3);
  });
});
