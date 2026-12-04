// node tools/end-run-processes.mjs <run pid> <shared test temp folder>
//
// Started by testTemp() (tools/vitest-temp.ts), detached, for each test run. It waits for the run's process to exit, however it ends:
// done, failed, or interrupted with Ctrl+C, which npm on Windows answers by terminating the run so that no test's teardown runs. It then
// looks for processes still running from the run's folders, `run-<pid>-*` in the shared folder, such as a holder a test started detached.
// With none, it removes the folders. Otherwise, or when it could not read the processes, it writes what it found to
// `left-running-<pid>.txt` in the shared folder, which the next run prints, and keeps the folders, since a record there is what can stop a
// holder or a server. It ends no process: it started none, and a command line that names a run's folder can be that of a process the run
// did not start, such as a shell listing the folder.
import { readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { alive, describe, processesUnder } from './test-processes.mjs';

/** How long the processes of a run that was terminated get to end with it. */
const EXITING_MS = 2_000;

const pid = Number(process.argv[2]);
const root = process.argv[3] ?? '';

while (alive(pid)) await new Promise((resolve) => setTimeout(resolve, 250));

const runs = readdirSync(root)
  .filter((name) => name.startsWith(`run-${pid}-`))
  .map((name) => join(root, name));

await new Promise((resolve) => setTimeout(resolve, EXITING_MS));

/** What the next run prints, or null when the run left no process. */
let report = null;

try {
  const left = runs.length === 0 ? [] : processesUnder(runs);

  if (left.length > 0) {
    report = `When the test run ${pid} ended, ${left.length} process(es) still ran that name its folder or were started by one that does. None was ended, and the run's folders stay. Check that the run started a process before ending it:${describe(left)}\n`;
  }
} catch (error) {
  report = `The processes the test run ${pid} left running could not be read, so its folders stay: ${error instanceof Error ? error.message : String(error)}\n`;
}

if (report !== null) {
  const file = join(root, `left-running-${pid}.txt`);

  // Written under another name first, so the next run never reads half of it.
  writeFileSync(`${file}.part`, report);
  renameSync(`${file}.part`, file);
} else {
  for (const run of runs) {
    try {
      rmSync(run, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
    } catch {
      // A file a process still holds: a later run removes the folder once it is stale.
    }
  }
}
