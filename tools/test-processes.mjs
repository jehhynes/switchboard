// Checks that the processes a test started ended with it. It ends a process only through the ChildProcess the test started it with,
// never by an id or by what a command line names, since either can name a process the test did not start. Plain JavaScript, so
// tools/end-run-processes.mjs runs it without a build. See docs/testing.md.
import { execFileSync } from 'node:child_process';
import { createConnection } from 'node:net';

/** @typedef {import('./test-processes.d.mts').TestProcess} TestProcess */

/** How long a test's teardown lets a process the test ended finish exiting. */
const EXITING_MS = 2_000;
/** How long a listener may take to accept a connection before it counts as too busy to accept, and so as running. */
const CONNECT_MS = 500;

export const REPORTER_ARGV0 = 'switchboard-test-process-reporter';
const reporterCommand = new RegExp(`^(?:${REPORTER_ARGV0}|"${REPORTER_ARGV0}")(?:\\s|$)`);

/**
 * Every running process, read with one Windows CIM query or one `ps`. A Unix process that has exited but is not yet reaped (state Z) is
 * left out: it runs nothing, and its parent reaps it. The Windows query starts `pwsh`, which takes half a second, so no test's teardown
 * calls this.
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
 * excluding reporters and their descendants. A command line can name a folder of a test that did not start its process, such as a
 * shell listing the folder, so the answer is only for a report: never end what it names.
 * @param {string[]} folders
 * @param {TestProcess[]} [given] The running processes; read from the OS when not given.
 * @param {NodeJS.Platform} [platform]
 * @returns {TestProcess[]}
 */
export function processesUnder(folders, given, platform = process.platform) {
  if (folders.length === 0) return [];

  const entries = given ?? listProcesses();
  // A nested reporter's root argument can be inside this run's folder. Identify it by its exact argv[0], and exclude its scan too.
  const reporters = entries.filter((entry) => entry.pid === process.pid || reporterCommand.test(entry.command));
  const excluded = new Set(withDescendants(reporters, entries).map((entry) => entry.pid));
  const all = entries.filter((entry) => !excluded.has(entry.pid));
  const patterns = folders.map((folder) => new RegExp(`(?<=^|[\\s"'=])${comparable(folder, platform).replace(/\/+$/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=[/"'\\s]|$)`));

  return withDescendants(
    all.filter((entry) => patterns.some((pattern) => pattern.test(comparable(entry.command, platform)))),
    all,
  );
}

/**
 * Whether a process with the id runs. It asks the OS and sends the process nothing.
 * @param {number} pid
 */
export function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return /** @type {NodeJS.ErrnoException} */ (error).code === 'EPERM';
  }
}

/**
 * Whether a process listens on the named pipe or socket `address`: one that accepts a connection, or is too busy to within `ms`.
 * The connection is closed at once and nothing is sent.
 * @param {string} address
 * @param {number} [ms]
 * @returns {Promise<boolean>}
 */
export function listening(address, ms = CONNECT_MS) {
  return new Promise((done) => {
    const settle = (/** @type {boolean} */ answer) => {
      clearTimeout(timer);
      socket.destroy();
      done(answer);
    };
    const socket = createConnection(address, () => settle(true));
    const timer = setTimeout(() => settle(true), ms);

    // No pipe or socket of the name, a socket file whose process is gone, or a name the OS takes from no one; any other error comes
    // from a listener.
    socket.on('error', (/** @type {NodeJS.ErrnoException} */ error) => settle(!['ENOENT', 'ECONNREFUSED', 'EINVAL', 'ENAMETOOLONG'].includes(error.code ?? '')));
  });
}

/** @param {import('node:child_process').ChildProcess} child */
const running = (child) => child.pid !== undefined && child.exitCode === null && child.signalCode === null;

/**
 * A test's teardown, after the test has ended what it started. It ends each of `children` still running, through the ChildProcess, and
 * waits up to `ms` for them, for each of `pids` and for the listener on each of `addresses` to be gone. It then fails the test for each
 * one that is not, since that process outlived the test, and ends none of those.
 * @param {import('./test-processes.d.mts').Started} started
 * @param {number} [ms]
 */
export async function endTestProcesses({ children = [], pids = [], addresses = [] }, ms = EXITING_MS) {
  // A ChildProcess that has not exited still holds its process, so the kill cannot reach a later process with its id. Node reports the
  // exits of children that ended together one after another, so the kills follow a turn of the event loop, by which each has reported.
  await new Promise((resolve) => setImmediate(resolve));

  for (const child of children.filter(running)) child.kill('SIGKILL');

  const left = async () => [
    ...children.filter(running).map((child) => `the child process ${child.pid} (${child.spawnargs.join(' ')})`),
    ...pids.filter(alive).map((pid) => `the process ${pid}`),
    ...(await Promise.all(addresses.map(async (address) => ((await listening(address)) ? [`a process listening on ${address}`] : [])))).flat(),
  ];
  let found = await left();

  for (const deadline = Date.now() + ms; found.length > 0 && Date.now() < deadline; found = await left()) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  if (found.length > 0) {
    throw new Error(`The test left ${found.length} process(es) running, which this check did not end:${found.map((entry) => `\n${entry}`).join('')}`);
  }
}

/** @param {TestProcess[]} entries */
export function describe(entries) {
  return entries.map((entry) => `\n${entry.pid} ${entry.command}`).join('');
}
