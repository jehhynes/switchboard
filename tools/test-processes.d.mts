/** A running process: its id, its parent's id and its command line. */
export interface TestProcess {
  pid: number;
  parent: number;
  command: string;
  /** When it started, on Windows only, where a parent's id can belong to a process that ended and a later one that reused the id. */
  started?: number;
}

/** Every running process. A Unix process that has exited but is not yet reaped is left out. */
export function listProcesses(): TestProcess[];

/**
 * The processes whose command line names one of `folders` or a path in it, as a whole argument or after `=`, with their descendants,
 * except this process.
 */
export function processesUnder(folders: string[], given?: TestProcess[], platform?: NodeJS.Platform): TestProcess[];

/** Whether a process with the id runs. */
export function alive(pid: number): boolean;

/**
 * Ends the processes `processesUnder(folders)` finds and waits up to `ms` for their exit. Answers the processes it found, and throws when
 * one is still running at the deadline.
 */
export function endProcessesUnder(folders: string[], ms?: number): Promise<TestProcess[]>;

/**
 * A test's teardown, after the test has ended what it started: ends any process still running from the test's `folders`, and any of
 * `earlier` still running, and then fails the test, since a process it started outlived it. Pass as `earlier` what `processesUnder(folders)`
 * answered before the test ended its processes, so that the program of a holder the test killed is found although its parent is gone.
 */
export function endTestProcesses(folders: string[], earlier?: TestProcess[]): Promise<void>;
