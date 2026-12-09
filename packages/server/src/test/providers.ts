import { parseSettings } from '@volant/domain/settings/settings';
import { claude } from '@volant/claude';
import { codex } from '@volant/codex';
import type { Contributions } from '../contributions.js';

/** The built-in providers, as apps/server registers them. */
export const BUILT_IN_PROVIDERS: Contributions['providers'] = [
  ['claude', claude()],
  ['codex', codex()],
];

const defaults = parseSettings('{}', BUILT_IN_PROVIDERS);
if ('errors' in defaults) throw new Error(JSON.stringify(defaults.errors));
export const DEFAULT_SETTINGS = defaults.settings;
