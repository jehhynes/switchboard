import { defineConfig } from 'vitest/config';
import { lowPriority } from '../../tools/low-priority.mjs';
import { sourceResolution } from '../../tools/vitest-source.js';
import { TEST_TIME_ZONE, testTemp } from '../../tools/vitest-temp.js';
import { ciTimeouts } from '../../tools/vitest-timeouts.js';

lowPriority();

// The page's model and DOM run in jsdom; the server's routes are tested in packages/server.
export default defineConfig({
  ...sourceResolution,
  // The page's .tsx parts are Preact components, compiled as build.mjs compiles them.
  esbuild: { jsx: 'automatic', jsxImportSource: 'preact' },
  test: {
    env: { ...testTemp(), TZ: TEST_TIME_ZONE },
    ...ciTimeouts,
    environment: 'jsdom',
    // A fresh context per file in a kept worker: jsdom costs far less to set up there than in a new process.
    pool: 'vmForks',
    // @pierre/diffs loads its themes with a dynamic import, which fails in a vm context, so the diff viewer's tests run in their own process.
    // The state rule's type checker runs about ten times slower in a vm context.
    poolMatchGlobs: [['**/test/{viewer,viewer.changes,viewer.cacheKeys,store}.test.ts', 'forks']],
    include: ['src/**/test/**/*.test.{ts,tsx}', 'scripts/test/**/*.test.ts', 'test/**/*.test.{ts,tsx}'],
    setupFiles: ['src/test/setup.ts'],
    // jsdom has no requestAnimationFrame, so the page's frame is a timer (frame.ts); fake timers add none, so that timer stays the page's frame.
    fakeTimers: { toFake: ['setTimeout', 'clearTimeout', 'setImmediate', 'clearImmediate', 'setInterval', 'clearInterval', 'Date', 'requestIdleCallback', 'cancelIdleCallback', 'hrtime', 'performance'] },
    coverage: {
      provider: 'v8',
      include: ['src/**/*.{ts,tsx}'],
      // The browser's entry points have nothing to run.
      exclude: ['src/**/test/**', 'src/entry.ts', 'src/pwa/swEntry.ts', 'src/offlineEntry.ts', 'src/console/consoleEntry.ts'],
      thresholds: { lines: 80, branches: 75, functions: 80, statements: 80 },
    },
  },
});
