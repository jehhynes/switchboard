// node tools/end-run-processes.mjs <run pid> <shared test temp folder>
//
// Started by testTemp() (tools/vitest-temp.ts), detached, for each test run. It waits for the run's process to exit, however it ends:
// done, failed, or interrupted with Ctrl+C, which npm on Windows answers by terminating the run so that it runs no exit handler. It then
// ends the processes still running from the run's folders, `run-<pid>-*` in the shared folder, such as a holder a test started detached,
// and removes the folders.
import { readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { alive, endProcessesUnder } from './test-processes.mjs';

const pid = Number(process.argv[2]);
const root = process.argv[3] ?? '';

while (alive(pid)) await new Promise((resolve) => setTimeout(resolve, 250));

const runs = readdirSync(root)
  .filter((name) => name.startsWith(`run-${pid}-`))
  .map((name) => join(root, name));

try {
  await endProcessesUnder(runs);
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
}

for (const run of runs) {
  try {
    rmSync(run, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  } catch {
    // Windows holds a file of a process just ended for a moment, which the retries wait out; a file a process still holds: a later run removes the folder once it is stale.
  }
}
