import type { ChildProcess } from 'node:child_process';

export function launchBrowser(
  command: string,
  args: string[],
  deps?: { spawn?: (command: string, args: string[], options: object) => ChildProcess },
): { browser: ChildProcess | null; exited: Promise<void>; ended: Error | null };
export function stopBrowser(
  browser: {
    pid?: number | undefined;
    exitCode: number | null;
    signalCode: string | null;
    kill(): boolean;
    on?(event: 'error', listener: (error: NodeJS.ErrnoException) => void): unknown;
    off?(event: 'error', listener: (error: NodeJS.ErrnoException) => void): unknown;
  } | null,
  exited: Promise<unknown>,
  deps?: { platform?: string; run?: (command: string, args: string[], options: object) => unknown; warn?: (line: string) => void },
): Promise<void>;
export function startTwice<T>(command: string, start: () => Promise<T>, options?: { log?: (line: string) => void; signal?: AbortSignal }): Promise<T>;
export const UNDECLARED: RegExp;
