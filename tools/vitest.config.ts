import { defineConfig } from 'vitest/config';
import { lowPriority } from './low-priority.mjs';
import { TEST_TIME_ZONE, testTemp } from './vitest-temp.js';
import { ciTimeouts } from './vitest-timeouts.js';

lowPriority();

// The repository tools' tests. tools/ is no workspace, so a change there runs the full `npm run verify`, which runs them.
export default defineConfig({
  test: {
    name: 'tools',
    env: { ...testTemp(), TZ: TEST_TIME_ZONE },
    ...ciTimeouts,
    include: ['test/**/*.test.ts'],
  },
});
