import { TEST_PLUGINS } from '../../test/sourcePlugins.js';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { checkErrors, loadConfig } from '../config.js';
import { BUILT_IN_PROVIDERS } from '../../test/providers.js';
import { tempHome } from '../../test/helpers.js';

/**
 * settings.json texts and what they loaded as, and the errors a check gave, recorded before the providers declared their own settings: the
 * file's values, playbooks and errors must stay the same.
 */
const CASES = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'settings-loads.json'), 'utf8')) as Array<{
  name: string;
  value: unknown;
  load: { settings: unknown; settingsError: string | null; settingsWarnings: string[]; playbooks: unknown[]; playbookErrors: unknown[] };
  check: string[];
}>;

let temp: ReturnType<typeof tempHome>;

beforeEach(() => {
  temp = tempHome();
});

afterEach(() => {
  temp.remove();
});

describe('settings.json with the providers declaring their settings', () => {
  it.each(CASES.map((entry) => [entry.name, entry]))('loads %s with the recorded values and errors', (_name, entry) => {
    const dir = join(temp.home, '.switchboard');

    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'settings.json'), JSON.stringify(entry.value, null, 2));

    const loaded = loadConfig(dir, BUILT_IN_PROVIDERS, undefined, undefined, TEST_PLUGINS);
    const check = checkErrors(entry.value, BUILT_IN_PROVIDERS, new Set(), undefined, TEST_PLUGINS).map((issue) => issue.message);

    expect(loaded.settings).toEqual(entry.load.settings);
    expect(loaded.settingsWarnings).toEqual(entry.load.settingsWarnings);
    expect([...loaded.playbooks.values()]).toEqual(entry.load.playbooks);
    expect(loaded.playbookErrors).toEqual(entry.load.playbookErrors);
    // A provider's settings are now read after the shared ones, so errors of several sessions keys can come in another order.
    expect([...check].sort()).toEqual([...entry.check].sort());
    expect(loaded.settingsError).toBe(entry.load.settingsError === null ? null : check.join(' '));
  });

  it('records a rejected file whose errors are each in its check', () => {
    const rejected = CASES.filter((entry) => entry.load.settingsError !== null);

    expect(rejected.length).toBeGreaterThan(3);

    for (const entry of rejected) {
      expect(entry.load.settingsError).toBe(entry.check.join(' '));
    }
  });
});
