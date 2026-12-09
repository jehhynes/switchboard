// @vitest-environment node
import { existsSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { withExtensionBrowser } from '../extension-browser.mjs';

/** A stand-in browser: Node writing its pid as the DevTools port into the profile `--user-data-dir` names, then waiting to be ended. */
const BROWSER = `
  const { mkdirSync, writeFileSync } = require('node:fs');
  const profile = process.argv.find((arg) => arg.startsWith('--user-data-dir=')).slice('--user-data-dir='.length);
  mkdirSync(profile, { recursive: true });
  writeFileSync(profile + '/DevToolsActivePort', process.pid + '\\n/devtools/browser/x');
  setInterval(() => {}, 1000);
`;

/** Whether the process is still running. */
function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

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
