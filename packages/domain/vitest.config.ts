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
    include: ['src/**/test/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      // Shared's marks are tested here, beside the grouping rules that use them.
      allowExternal: true,
      include: ['**/domain/src/**/*.ts', '**/shared/src/list/marks.ts'],
      // Core's flow and store tests exercise these through the store, and core's coverage counts them; the server's History tests exercise
      // the command, fact and server history lines, and the server's coverage counts them.
      exclude: [
        '**/src/**/test/**',
        '**/domain/src/conversation/{conversation,conversationRules}.ts',
        '**/domain/src/git/repo.ts',
        '**/domain/src/providers/provider.ts',
        '**/domain/src/reports/reports.ts',
        '**/domain/src/transitions/{approval,commandHistory,domain,doneCheck,facts,focus,historyLine,limit,observation,serverHistory,sessionHistory,sessionStart,starts}.ts',
      ],
      thresholds: { lines: 85, branches: 85, functions: 85, statements: 85 },
    },
  },
});
