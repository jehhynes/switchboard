export function stopBrowser(
  browser: { pid?: number; exitCode: number | null; signalCode: string | null; kill(): boolean },
  exited: Promise<unknown>,
  deps?: { platform?: string; run?: (command: string, args: string[], options: object) => unknown },
): Promise<void>;
export function removeTemp(dir: string, deps?: { rm?: (dir: string, options: object) => void; warn?: (line: string) => void }): void;
