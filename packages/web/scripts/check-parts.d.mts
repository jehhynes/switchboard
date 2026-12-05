import type { ChildProcess } from 'node:child_process';

export function runParts(
  script: string,
  args: string[],
  parts: Array<{ name: string; args: string[] }>,
  options: {
    jobs: number;
    spawn?: (command: string, args: string[], options: object) => ChildProcess;
    print?: (text: string) => void;
    now?: () => number;
  },
): Promise<string[]>;
export function exitAfterOutput(
  code: number,
  text: string,
  deps?: { stdout?: { write(text: string, done: () => void): unknown }; exit?: (code: number) => void },
): Promise<void>;
