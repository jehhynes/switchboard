import { defineConfig } from 'vitest/config';
import { lowPriority } from '../../tools/low-priority.mjs';
import { sourceConditions } from '../../tools/vitest-source.js';
import { testTemp } from '../../tools/vitest-temp.js';
import { ciTimeouts } from '../../tools/vitest-timeouts.js';

lowPriority();

// Board DOM and hub reads run in jsdom; main.ts and background.ts only wire them to Chrome.
export default defineConfig({
  ...sourceConditions,
  test: {
    env: testTemp(),
    ...ciTimeouts,
    environment: 'jsdom',
    // A fresh context per file in a kept worker: jsdom costs far less to set up there than in a new process.
    pool: 'vmForks',
    include: ['test/**/*.test.ts'],
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/main.ts', 'src/background.ts', 'src/panePage.ts', 'src/iframeHost.ts', 'src/layoutStart.ts', 'src/chrome.d.ts'],
      thresholds: { lines: 85, branches: 85, functions: 85, statements: 85 },
    },
  },
});
