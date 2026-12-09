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
      // Claude's conversation reader and adapter are tested here, composed with the server's conversation log, which claude cannot depend on;
      // shared's route and event declarations are tested here, through the server's routes, and domain's command, fact and server history
      // lines through the History read model; shared's report arguments and the domain modules the flow and store tests exercise, through the
      // store.
      allowExternal: true,
      include: [
        '**/server/src/**/*.ts',
        '**/claude/src/conversation/conversation.ts',
        '**/claude/src/conversation/adapter.ts',
        '**/shared/src/routes/**/*.ts',
        '**/shared/src/reports/reportArgs.ts',
        '**/domain/src/conversation/{conversation,conversationRules}.ts',
        '**/domain/src/git/repo.ts',
        '**/domain/src/providers/provider.ts',
        '**/domain/src/reports/reports.ts',
        '**/domain/src/transitions/{approval,commandHistory,domain,doneCheck,facts,focus,historyLine,limit,observation,serverHistory,sessionHistory,sessionStart,starts}.ts',
      ],
      exclude: ['**/server/src/**/test/**', '**/server/src/index.ts', '**/shared/src/routes/test/**'],
      thresholds: { lines: 85, branches: 85, functions: 85, statements: 85 },
    },
  },
});
