// Ends the processes tests start, found by the test folders their command lines name. Plain JavaScript, so the process that ends a
// test run's processes after the run (tools/end-run-processes.mjs) runs it without a build. See docs/testing.md.
import { execFileSync } from 'node:child_process';

/** @typedef {import('./test-processes.d.mts').TestProcess} TestProcess */

/** How long a test's teardown lets a process it ended finish exiting. */
const EXITING_MS = 2_000;

/**
 * Every running process, read with one Windows CIM query or one `ps`. A Unix process that has exited but is not yet reaped (state Z) is
 * left out: it runs nothing, and its parent reaps it.
 * @returns {TestProcess[]}
 */
export function listProcesses() {
  if (process.platform === 'win32') {
    const query = 'Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, @{ n = "Started"; e = { $_.CreationDate.Ticks } }, CommandLine | ConvertTo-Json -Compress';
    // A command line can hold a control character that the JSON text carries raw; outside strings it would be whitespace anyway.
    const text = execFileSync('pwsh', ['-NoProfile', '-NonInteractive', '-Command', query], { encoding: 'utf8', windowsHide: true, maxBuffer: 64 * 1024 * 1024 });
    /** @type {Array<{ ProcessId: number; ParentProcessId: number; Started: number | null; CommandLine: string | null }>} */
    const rows = JSON.parse(text.replace(/[\u0000-\u001f]/g, ' '));

    return rows.map((row) => ({ pid: row.ProcessId, parent: row.ParentProcessId, command: row.CommandLine ?? '', ...(row.Started === null ? {} : { started: row.Started }) }));
  }

  return execFileSync('ps', ['-A', '-ww', '-o', 'pid=,ppid=,stat=,args='], { encoding: 'utf8' })
    .split('\n')
    .flatMap((line) => {
      const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s(.*)$/.exec(line);

      return match === null || match[3]?.startsWith('Z') ? [] : [{ pid: Number(match[1]), parent: Number(match[2]), command: match[4] ?? '' }];
    });
}

/**
 * A path or command line with forward slashes, and in lower case on Windows, whose paths ignore case.
 * @param {string} text
 * @param {NodeJS.Platform} platform
 */
function comparable(text, platform) {
  const slashed = text.replaceAll('\\', '/');

  return platform === 'win32' ? slashed.toLowerCase() : slashed;
}

/**
 * `seeds` with their descendants in `all`. A descendant on Windows must have started after its parent, since Windows keeps the id of a
 * parent that ended, which a later process can reuse.
 * @param {TestProcess[]} seeds
 * @param {TestProcess[]} all
 * @returns {TestProcess[]}
 */
function withDescendants(seeds, all) {
  const found = new Map(seeds.map((entry) => [entry.pid, entry]));

  for (let grew = true; grew; ) {
    grew = false;

    for (const entry of all) {
      const parent = found.get(entry.parent);

      if (parent !== undefined && !found.has(entry.pid) && (parent.started === undefined || entry.started === undefined || entry.started >= parent.started)) {
        found.set(entry.pid, entry);
        grew = true;
      }
    }
  }

  return [...found.values()];
}

/**
 * The processes whose command line names one of `folders` or a path in it, as a whole argument or after `=`, with their descendants,
 * except this process.
 * @param {string[]} folders
 * @param {TestProcess[]} [given] The running processes; read from the OS when not given.
 * @param {NodeJS.Platform} [platform]
 * @returns {TestProcess[]}
 */
export function processesUnder(folders, given, platform = process.platform) {
  if (folders.length === 0) return [];

  const all = (given ?? listProcesses()).filter((entry) => entry.pid !== process.pid);
  const patterns = folders.map((folder) => new RegExp(`(?<=^|[\\s"'=])${comparable(folder, platform).replace(/\/+$/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=[/"'\\s]|$)`));

  return withDescendants(
    all.filter((entry) => patterns.some((pattern) => pattern.test(comparable(entry.command, platform)))),
    all,
  );
}

/** @param {number} pid */
export function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return /** @type {NodeJS.ErrnoException} */ (error).code === 'EPERM';
  }
}

/**
 * Ends `entries` and waits up to `ms` for their exit, yielding meanwhile so that Node reaps a child of this process. Throws when one is
 * still running at the deadline.
 * @param {TestProcess[]} entries
 * @param {number} ms
 */
async function end(entries, ms) {
  for (const entry of entries) {
    try {
      process.kill(entry.pid, 'SIGKILL');
    } catch {
      // Gone already.
    }
  }

  for (const deadline = Date.now() + ms; entries.some((entry) => alive(entry.pid)); await new Promise((resolve) => setTimeout(resolve, 50))) {
    if (Date.now() > deadline) {
      throw new Error(`Processes still running ${ms / 1000} seconds after they were ended: ${describe(entries.filter((entry) => alive(entry.pid)))}`);
    }
  }
}

/**
 * Ends the processes `processesUnder(folders)` finds and waits up to `ms` for their exit. Answers the processes it found, and throws when
 * one is still running at the deadline.
 * @param {string[]} folders
 * @param {number} [ms]
 * @returns {Promise<TestProcess[]>}
 */
export async function endProcessesUnder(folders, ms = 10_000) {
  const found = processesUnder(folders);

  await end(found, ms);
  return found;
}

/**
 * A test's teardown, after the test has ended what it started: ends any process still running from the test's `folders`, and any of
 * `earlier` still running, and then fails the test, since a process it started outlived it. Pass as `earlier` what `processesUnder(folders)`
 * answered before the test ended its processes, so that the program of a holder the test killed is found although its parent is gone.
 * @param {string[]} folders
 * @param {TestProcess[]} [earlier]
 */
export async function endTestProcesses(folders, earlier = []) {
  if (folders.length === 0 && earlier.length === 0) return;

  /** @type {Map<number, TestProcess>} */
  const known = new Map(earlier.map((entry) => [entry.pid, entry]));
  // The running processes from the folders, those known before still running, and their descendants. Each call reads the processes
  // again, so a child a process starts meanwhile is found too.
  const running = () => {
    const all = listProcesses();
    // The same process, not a later one that reused its id.
    const same = (/** @type {TestProcess} */ entry) => {
      const before = known.get(entry.pid);

      return before !== undefined && before.command === entry.command && before.started === entry.started;
    };
    const found = withDescendants([...processesUnder(folders, all), ...all.filter(same)], all);

    for (const entry of found) known.set(entry.pid, entry);
    return found;
  };

  // A process the test's teardown ended can still be exiting, as after taskkill, or a holder's program after the hang-up of its terminal.
  let left = running();

  for (const deadline = Date.now() + EXITING_MS; left.length > 0 && Date.now() < deadline; ) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    left = running();
  }

  await end(left, 10_000);

  if (left.length > 0) {
    throw new Error(`The test left ${left.length} process(es) running from its folders, now ended: ${describe(left)}`);
  }
}

/** @param {TestProcess[]} entries */
function describe(entries) {
  return entries.map((entry) => `\n${entry.pid} ${entry.command}`).join('');
}
