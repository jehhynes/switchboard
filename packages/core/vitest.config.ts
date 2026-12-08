import { defineConfig } from 'vitest/config';
import { lowPriority } from '../../tools/low-priority.mjs';
import { sourceResolution } from '../../tools/vitest-source.js';
import { TEST_TIME_ZONE, testTemp } from '../../tools/vitest-temp.js';
import { ciTimeouts } from '../../tools/vitest-timeouts.js';

lowPriority();

export default defineConfig({
  ...sourceResolution,
  test: {
    env: { ...testTemp(), TZ: TEST_TIME_ZONE },
    ...ciTimeouts,
    include: ['src/**/test/**/*.test.ts', 'test/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      // Shared's marks and report arguments are tested here, beside the grouping rules and report tools that use them.
      allowExternal: true,
      include: ['**/core/src/**/*.ts', '**/shared/src/list/marks.ts', '**/shared/src/reports/reportArgs.ts'],
      exclude: ['**/core/src/**/test/**', '**/core/src/index.ts'],
      thresholds: { lines: 85, branches: 85, functions: 85, statements: 85 },
    },
  },
});
