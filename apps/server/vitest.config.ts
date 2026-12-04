import { defineConfig } from 'vitest/config';
import { lowPriority } from '../../tools/low-priority.mjs';
import { sourceResolution } from '../../tools/vitest-source.js';
import { TEST_TIME_ZONE, testTemp } from '../../tools/vitest-temp.js';

lowPriority();

// Spawn tests run the built entry point; package logic has its own coverage floors.
export default defineConfig({
  ...sourceResolution,
  test: { env: { ...testTemp(), TZ: TEST_TIME_ZONE }, include: ['src/**/test/**/*.test.ts'], testTimeout: 30_000, hookTimeout: 30_000 },
});
