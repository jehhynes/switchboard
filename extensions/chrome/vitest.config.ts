import { defineConfig } from 'vitest/config';
import { lowPriority } from '../../tools/low-priority.mjs';
import { sourceResolution } from '../../tools/vitest-source.js';
import { TEST_TIME_ZONE, testTemp } from '../../tools/vitest-temp.js';
import { ciTimeouts } from '../../tools/vitest-timeouts.js';

lowPriority();

// Board DOM and server reads run in jsdom; main.ts and background.ts only wire them to Chrome.
export default defineConfig({
  ...sourceResolution,
  test: {
    env: { ...testTemp(), TZ: TEST_TIME_ZONE },
    ...ciTimeouts,
    environment: 'jsdom',
    // A fresh context per file in a kept worker: jsdom costs far less to set up there than in a new process.
    pool: 'vmForks',
    include: ['src/**/test/**/*.test.ts'],
    setupFiles: ['src/test/setup.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/**/test/**', 'src/github/main.ts', 'src/background.ts', 'src/panePage.ts', 'src/embedding/iframeHost.ts', 'src/github/layoutStart.ts', 'src/chrome.d.ts'],
      thresholds: { lines: 85, branches: 85, functions: 84, statements: 85 },
    },
  },
});
