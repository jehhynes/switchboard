import type { IncomingMessage, ServerResponse } from 'node:http';

export function waitForExtension(label: string, ready: () => Promise<boolean>): Promise<void>;
export function withExtensionBrowser<C>(
  options: {
    command: string;
    args: (profile: string, proxyPort: number) => string[];
    respond: (request: IncomingMessage, response: ServerResponse) => void;
    portFile: string;
    readPort: (text: string) => number;
    connect: (port: number) => Promise<C>;
    log?: (line: string) => void;
  },
  check: (connection: C, onClose: (close: () => Promise<unknown>) => void) => Promise<void>,
): Promise<void>;
