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
      // Shared's report arguments and the domain modules the flow and store tests exercise are tested here, through the store.
      allowExternal: true,
      include: [
        '**/core/src/**/*.ts',
        '**/shared/src/reports/reportArgs.ts',
        '**/domain/src/conversation/{conversation,conversationRules}.ts',
        '**/domain/src/git/repo.ts',
        '**/domain/src/providers/provider.ts',
        '**/domain/src/reports/reports.ts',
        '**/domain/src/transitions/{approval,domain,doneCheck,focus,historyLine,limit,observation,sessionHistory,sessionStart,starts}.ts',
      ],
      exclude: ['**/src/**/test/**', '**/core/src/index.ts'],
      thresholds: { lines: 85, branches: 85, functions: 85, statements: 85 },
    },
  },
});
