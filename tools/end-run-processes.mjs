// node tools/end-run-processes.mjs <run pid> <shared test temp folder>
//
// Started by testTemp() (tools/vitest-temp.ts) for each test run. Locally it runs detached and waits for the run's process to exit,
// including when npm on Windows terminates it on Ctrl+C. In CI it runs synchronously during the run's exit.
// It looks for processes still running from the run's folders, `run-<pid>-*` in the shared folder, such as a holder a test started detached.
// With none, it removes the folders. Otherwise, or when it could not read the processes, it writes what it found to
// `left-running-<pid>.txt` in the shared folder, which the next run prints, and keeps the folders. CI also prints the report immediately
// and exits non-zero if it found a process. A record in the folder can stop a holder or a server. The reporter ends no process.
// It started none, and a process the run did not start can name a run folder, such as a shell listing it.
import { readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { alive, describe, processesUnder } from './test-processes.mjs';

/** How long to let the run's processes finish exiting before listing survivors. */
const EXITING_MS = 2_000;

const pid = Number(process.argv[2]);
const root = process.argv[3] ?? '';
const ci = Boolean(process.env.CI);

while (!ci && alive(pid)) await new Promise((resolve) => setTimeout(resolve, 250));

let names;

try {
  names = readdirSync(root);
} catch (error) {
  // The enclosing run can already have removed the nested reporter's folders.
  if (error?.code !== 'ENOENT') throw error;
  process.exit(0);
}

const runs = names
  .filter((name) => name.startsWith(`run-${pid}-`))
  .map((name) => join(root, name));

await new Promise((resolve) => setTimeout(resolve, EXITING_MS));

/** The diagnostic to keep, or null when the run left no process. */
let report = null;

try {
  const left = runs.length === 0 ? [] : processesUnder(runs);

  if (left.length > 0) {
    report = `When the test run ${pid} ended, ${left.length} process(es) still ran that name its folder or were started by one that does. None was ended, and the run's folders stay. Check that the run started a process before ending it:${describe(left)}\n`;
    if (ci) process.exitCode = 1;
  }
} catch (error) {
  report = `The processes the test run ${pid} left running could not be read, so its folders stay: ${error instanceof Error ? error.message : String(error)}\n`;
}

if (report !== null) {
  if (ci) console.error(report.trimEnd());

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
