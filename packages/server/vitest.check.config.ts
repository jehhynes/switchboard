// On-demand checks that time the server's event loop. Their times depend on the machine, so they stay out of every suite that always runs
// (docs/testing.md § Required checks).
import { defineConfig } from 'vitest/config';
import base from './vitest.config.js';

export default defineConfig({ ...base, test: { ...base.test, include: ['src/**/test/**/*.check.ts'] } });
