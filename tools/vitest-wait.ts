import { TestRunner } from 'vitest';

/**
 * `vi.waitFor`'s options for a wait whose time is the machine's, such as a worker thread's build or a spawned process: the running test's own
 * timeout as the limit, so machine load lengthens the wait and only the test's timeout ends it (docs/testing.md).
 */
export const withinTest = (): { timeout: number } => ({ timeout: TestRunner.getCurrentTest()?.timeout ?? 5_000 });
