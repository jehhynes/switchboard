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
export function openChrome(
  command: string,
  args: string[],
  dir: string,
  options?: { deadlineMs?: number; log?: (line: string) => void; fetch?: (url: string, init?: object) => Promise<{ json(): Promise<unknown> }> },
): Promise<{ launch: ReturnType<typeof launchBrowser>; socket: WebSocket }>;
export function removeTemp(dir: string, deps?: { rm?: (dir: string, options: object) => void; warn?: (line: string) => void }): void;
export const UNDECLARED: RegExp;
export function undeclaredAnswer(message: { id?: number; method?: string; params?: { type?: string; args?: Array<{ value?: unknown }> } }): string | null;
