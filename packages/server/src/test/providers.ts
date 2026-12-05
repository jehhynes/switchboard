import { claude } from '@switchboard/claude';
import { codex } from '@switchboard/codex';
import type { Contributions } from '../contributions.js';

/** The built-in providers, as apps/server registers them. */
export const BUILT_IN_PROVIDERS: Contributions['providers'] = [
  ['claude', claude()],
  ['codex', codex()],
];
