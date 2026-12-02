import { describe, expect, it } from 'vitest';
import { unitTests } from '../../../tools/run-checks.mjs';

describe('unitTests', () => {
  it('UnitTests_NamedProjects_PassWithNoTestsOnlyThen', () => {
    // apps/hub has only integration tests, so a named project may have none; every workspace's run, or named files, must find some.
    expect(unitTests({ projects: ['@switchboard/hub-app'] }).args).toEqual(['vitest', 'run', '--coverage.enabled=false', '--passWithNoTests', '--exclude', '**/*.int.test.ts', '--exclude', '**/node_modules/**', '--project', '@switchboard/hub-app']);
    expect(unitTests().args).not.toContain('--passWithNoTests');
    expect(unitTests({ projects: ['@switchboard/web'], files: ['packages/web/test/page.test.ts'] }).args).not.toContain('--passWithNoTests');
  });
});
