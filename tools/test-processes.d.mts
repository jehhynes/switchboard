import type { ChildProcess } from 'node:child_process';

/** A running process: its id, its parent's id and its command line. */
export interface TestProcess {
  pid: number;
  parent: number;
  command: string;
  /** When it started, on Windows only, where a parent's id can belong to a process that ended and a later one that reused the id. */
  started?: number;
}

/** What a test started, for its teardown to check. */
export interface Started {
  /** The processes the test started itself. Each one still running is ended through its ChildProcess. */
  children?: ChildProcess[];
  /** The ids of processes the test's processes started, such as the program a holder runs. Checked, never ended. */
  pids?: number[];
  /** The named pipes or sockets the test's processes listen on, such as the lock of a holder of the test's folder. Checked, never ended. */
  addresses?: string[];
}

/** Every running process. A Unix process that has exited but is not yet reaped is left out. Slow on Windows: no test's teardown calls it. */
export function listProcesses(): TestProcess[];

export const REPORTER_ARGV0: string;

/**
 * The processes whose command line names one of `folders` or a path in it, as a whole argument or after `=`, with their descendants,
 * excluding reporters and their descendants. Only for a report: a command line can name a folder of a test that did not start its process.
 */
export function processesUnder(folders: string[], given?: TestProcess[], platform?: NodeJS.Platform): TestProcess[];

/** Whether a process with the id runs. It sends the process nothing. */
export function alive(pid: number): boolean;

/** Whether a process listens on the named pipe or socket: one that accepts a connection, or is too busy to within `ms`. */
export function listening(address: string, ms?: number): Promise<boolean>;

/**
 * A test's teardown, after the test has ended what it started. It ends each of `children` still running, through the ChildProcess, and
 * waits up to `ms` for them, for each of `pids` and for the listener on each of `addresses` to be gone. It then fails the test for each
 * one that is not, since that process outlived the test, and ends none of those.
 */
export function endTestProcesses(started: Started, ms?: number): Promise<void>;

/** A line for each process, with its id and command line. */
export function describe(entries: TestProcess[]): string;
