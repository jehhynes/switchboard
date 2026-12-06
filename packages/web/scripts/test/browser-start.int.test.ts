// @vitest-environment node
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import type { IncomingMessage, Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Duplex } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import { openChrome } from '../browser-process.mjs';
import { withExtensionBrowser } from '../extension-browser.mjs';

/** A stand-in browser: Node writing its pid as the DevTools port into the profile `--user-data-dir` names, then waiting to be ended. */
const BROWSER = `
  const { mkdirSync, writeFileSync } = require('node:fs');
  const profile = process.argv.find((arg) => arg.startsWith('--user-data-dir=')).slice('--user-data-dir='.length);
  mkdirSync(profile, { recursive: true });
  writeFileSync(profile + '/DevToolsActivePort', process.pid + '\\n/devtools/browser/x');
  setInterval(() => {}, 1000);
`;

const dirs: string[] = [];
const servers: Server[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
  for (const server of servers.splice(0)) server.close();
});

/** Whether the process is still running. */
function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** The port a DevTools URL names: the stand-in's pid, which can pass the 65535 `URL` allows. */
const portOf = (url: string) => Number(/:(\d+)\//.exec(url)![1]);

/** A loopback WebSocket endpoint that completes the handshake on `/accept` and refuses any other path, as a DevTools page that does not answer. */
async function endpoint() {
  const server = createServer();

  server.on('upgrade', (request: IncomingMessage, socket: Duplex) => {
    if (request.url !== '/accept') {
      socket.destroy();
      return;
    }

    const accept = createHash('sha1').update(`${request.headers['sec-websocket-key']}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');

    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  servers.push(server);
  return `ws://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

/** A DevTools `/json` listing a page at `pageOf(n)` for the nth browser's port, recording the ports asked. */
function devTools(pageOf: (start: number) => string) {
  const asked: number[] = [];
  const request = async (url: string) => {
    const port = portOf(url);

    if (!asked.includes(port)) asked.push(port);
    return { json: async () => [{ type: 'page', webSocketDebuggerUrl: pageOf(asked.indexOf(port)) }] };
  };

  return { asked, request };
}

describe("starting a check's Chrome (CI runs 47659207546, 47663021367)", () => {
  it('ends a first start whose DevTools connection failed, logs why, and starts the browser once more', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sb-start-check-'));
    const ws = await endpoint();
    const { asked, request } = devTools((start) => (start === 0 ? `${ws}/refuse` : `${ws}/accept`));
    const logs: string[] = [];

    dirs.push(dir);

    const started = await openChrome(process.execPath, ['-e', BROWSER, '--'], dir, { log: (line: string) => logs.push(line), fetch: request });

    try {
      expect(asked).toHaveLength(2);
      expect(running(asked[0]!)).toBe(false);
      expect(logs).toEqual([`${process.execPath} did not start (DevTools refused the connection); starting it once more.`]);
      expect(started.socket.readyState).toBe(WebSocket.OPEN);
      expect(started.launch.ended).toBeNull();
    } finally {
      started.socket.close();
      started.launch.browser?.kill();
      await started.launch.exited;
    }
  });

  it("fails with the second start's reason when it fails too, starting no third and leaving neither running", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sb-start-check-'));
    const ws = await endpoint();
    const { asked, request } = devTools(() => `${ws}/refuse`);

    dirs.push(dir);

    await expect(openChrome(process.execPath, ['-e', BROWSER, '--'], dir, { log: () => {}, fetch: request })).rejects.toThrow('DevTools refused the connection');
    expect(asked).toHaveLength(2);
    expect(asked.filter(running)).toEqual([]);
  });
});

describe("starting an extension check's browser", () => {
  /**
   * withExtensionBrowser on the stand-in browser, whose connection `connect` makes, recording each start's profile and what it logs; with
   * `badArgs`, the first start's arguments throw, as writing Firefox's prefs into its profile can.
   */
  function extension(connect: (port: number) => Promise<number>, check: (port: number) => Promise<void>, badArgs = false) {
    const profiles: string[] = [];
    const logs: string[] = [];
    const run = withExtensionBrowser(
      {
        command: process.execPath,
        args: (profile: string) => {
          profiles.push(profile);
          if (badArgs && profiles.length === 1) throw new Error('EPERM: user.js');
          return ['-e', BROWSER, '--', '--user-data-dir=' + profile];
        },
        respond: (_request: unknown, response: { end(): void }) => response.end(),
        portFile: 'DevToolsActivePort',
        readPort: (text: string) => Number(text.split('\n')[0]),
        connect,
        log: (line: string) => logs.push(line),
      },
      check,
    );

    return { run, profiles, logs };
  }

  it('ends a first start whose connection failed, logs why, and runs the check on the second', async () => {
    const connected: number[] = [];
    let checked: number | null = null;
    const { run, profiles, logs } = extension(
      async (port) => {
        connected.push(port);
        if (connected.length === 1) throw new Error('browserType.connectOverCDP: Timeout 8000ms exceeded');
        return port;
      },
      async (port) => {
        checked = port;
      },
    );

    await run;

    expect(connected).toHaveLength(2);
    expect(running(connected[0]!)).toBe(false);
    expect(checked).toBe(connected[1]);
    expect(logs).toEqual([`${process.execPath} did not start (browserType.connectOverCDP: Timeout 8000ms exceeded); starting it once more.`]);
    expect(profiles.filter(existsSync)).toEqual([]);
  });

  it("fails with the second start's reason when it fails too, removing both profiles and ending both browsers", async () => {
    const connected: number[] = [];
    const { run, profiles } = extension(
      async (port) => {
        connected.push(port);
        throw new Error('WebDriver BiDi refused the connection');
      },
      async () => {},
    );

    await expect(run).rejects.toThrow('WebDriver BiDi refused the connection');
    expect(profiles).toHaveLength(2);
    expect(profiles.filter(existsSync)).toEqual([]);
    expect(connected.filter(running)).toEqual([]);
  });

  it("removes the profile of a first start whose arguments threw, and runs the check on the second", async () => {
    let checked = false;
    const { run, profiles, logs } = extension(async (port) => port, async () => {
      checked = true;
    }, true);

    await run;

    expect(checked).toBe(true);
    expect(logs).toEqual([`${process.execPath} did not start (EPERM: user.js); starting it once more.`]);
    expect(profiles).toHaveLength(2);
    expect(profiles.filter(existsSync)).toEqual([]);
  });
});
