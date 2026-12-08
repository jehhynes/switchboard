import { spawn, spawnSync, execFileSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { answers } from '@switchboard/core/folders/answers';
import { afterEach, describe, expect, it } from 'vitest';
import { endTestProcesses } from '../../../../tools/test-processes.mjs';
import { HolderClient } from '../client.js';
import { CLOSE_GRACE_MS, SCROLLBACK_LINES } from '../protocol.js';
import { holderLockAddress, parseHolderRecord, recordPath } from '../record.js';
import type { HolderRecord } from '../record.js';

const MAIN = join(import.meta.dirname, '..', '..', 'dist', 'main.js');
const folders: string[] = [];
/** The processes the tests started, which the teardown ends. */
const children: ChildProcess[] = [];
/** The programs the tests' holders ran, which end with their holder: the teardown checks that they did, and ends none. */
const pids: number[] = [];

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

afterEach(async () => {
  const used = folders.splice(0);

  // The folder of a test that left a process stays, with the record that can stop a holder.
  await endTestProcesses({ children: children.splice(0), pids: pids.splice(0), addresses: used.map((switchboardFolder) => holderLockAddress(switchboardFolder)) });

  for (const switchboardFolder of used) {
    rmSync(switchboardFolder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

function newSwitchboardFolder(): string {
  const switchboardFolder = mkdtempSync(join(tmpdir(), 'holder-'));

  folders.push(switchboardFolder);

  return switchboardFolder;
}

interface StartedHolder {
  pid: number;
  /** The exit code, or the signal that ended it. */
  exited: Promise<number | string | null>;
  /** What the holder wrote to its output, which the server sends to holder.log. */
  output: () => string;
  /** Ends the holder without letting it clean up, as a crash does. */
  kill: () => void;
}

/** Starts the built holder detached, as the server does, with its output in a file of the Switchboard folder. */
function startHolder(switchboardFolder: string, extra: string[] = []): StartedHolder {
  const outputPath = join(switchboardFolder, `holder-output-${Date.now()}-${Math.random().toString(16).slice(2)}.log`);
  const output = openSync(outputPath, 'a');
  const child = spawn(process.execPath, [MAIN, `--switchboard-folder=${switchboardFolder}`, '--build=test-build', ...extra], { detached: true, stdio: ['ignore', output, output], windowsHide: true });

  closeSync(output);
  children.push(child);

  return {
    pid: child.pid!,
    exited: new Promise((resolve) => child.once('exit', (code, signal) => resolve(code ?? signal))),
    output: () => (existsSync(outputPath) ? readFileSync(outputPath, 'utf8') : ''),
    kill: () => void child.kill('SIGKILL'),
  };
}

/**
 * The record `holder` wrote, waiting up to 10 seconds. A failure names the start (`which`), and says whether the holder exited, with its
 * exit code, or was still running, and what it wrote to its output.
 */
async function record(switchboardFolder: string, holder: StartedHolder, which = 'The holder'): Promise<HolderRecord> {
  const startedAt = Date.now();
  const deadline = startedAt + 10_000;
  const ended: { code?: number | string | null } = {};

  void holder.exited.then((code) => (ended.code = code));

  while (Date.now() < deadline) {
    if (existsSync(recordPath(switchboardFolder))) {
      const found = parseHolderRecord(readFileSync(recordPath(switchboardFolder), 'utf8'));

      if (found !== null && found.pid === holder.pid) {
        return found;
      }
    }

    if ('code' in ended) {
      break;
    }

    await new Promise((resolve) => setTimeout(resolve, 50));
  }

  const state = 'code' in ended ? `exited with code ${String(ended.code)}` : 'was still running';

  throw new Error(`${which} (pid ${holder.pid}) wrote no record within ${((Date.now() - startedAt) / 1000).toFixed(1)} seconds and ${state}. Its output:\n${holder.output()}`);
}

async function until(check: () => boolean | Promise<boolean>, what: string, ms = 10_000): Promise<void> {
  const deadline = Date.now() + ms;

  while (!(await check())) {
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${what}.`);
    }

    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

const nodeProgram = (code: string) => ({ file: process.execPath, args: ['-e', code], cwd: tmpdir(), env: Object.fromEntries(Object.entries(process.env).filter((entry): entry is [string, string] => entry[1] !== undefined)), cols: 80, rows: 24 });

describe('built holder', () => {
  it('refuses a Switchboard folder given as --home with its usage line, and writes nothing there', () => {
    const switchboardFolder = newSwitchboardFolder();
    const run = spawnSync(process.execPath, [MAIN, `--home=${switchboardFolder}`, '--build=test-build'], { encoding: 'utf8', timeout: 10_000, windowsHide: true });

    expect(run.status).toBe(2);
    expect(run.stderr).toContain('Usage: holder.js --switchboard-folder=<Switchboard folder> [--build=<build>]');
    expect(existsSync(recordPath(switchboardFolder))).toBe(false);
  });

  it('writes a record a client can connect with, and refuses a second holder for the same Switchboard folder', async () => {
    const switchboardFolder = newSwitchboardFolder();
    const first = startHolder(switchboardFolder);
    const found = await record(switchboardFolder, first);

    expect(found).toMatchObject({ protocol: 3, build: 'test-build', pid: first.pid });
    expect(found.token).toMatch(/^[0-9a-f]{64}$/);

    const second = startHolder(switchboardFolder);

    expect(await second.exited).toBe(0);
    expect(parseHolderRecord(readFileSync(recordPath(switchboardFolder), 'utf8'))?.pid).toBe(first.pid);

    const client = await HolderClient.connect({ port: found.port, token: found.token });

    expect(client.welcome).toEqual({ protocol: 3, build: 'test-build', pid: first.pid });
    client.close();
  }, 30_000);

  it('runs a program in a real pseudo-terminal that outlives the client, kills its tree, and shuts down once none is live', async () => {
    const switchboardFolder = newSwitchboardFolder();
    const holder = startHolder(switchboardFolder);
    const found = await record(switchboardFolder, holder);
    let client = await HolderClient.connect({ port: found.port, token: found.token });
    const program = "const c = require('child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }); process.stdout.write('ready ' + process.stdout.columns + 'x' + process.stdout.rows + ' child=' + c.pid + '\\n'); setInterval(() => {}, 1000);";
    const { pid } = await client.spawn({ session: 's1', label: 'item 1', ...nodeProgram(program) });

    await until(async () => /ready 80x24 child=\d+/.test((await client.screen('s1')).head), 'the program output');

    const child = Number(/child=(\d+)/.exec((await client.screen('s1')).head)![1]);

    pids.push(child);
    expect(alive(child)).toBe(true);
    client.close();
    client = await HolderClient.connect({ port: found.port, token: found.token });
    expect((await client.list()).map((entry) => [entry.session, entry.pid, entry.exitedAt])).toEqual([['s1', pid, null]]);
    await expect(client.shutdown()).rejects.toThrow('The terminal holder holds 1 live session.');
    expect(await client.kill('s1')).not.toBeUndefined();
    expect(alive(pid)).toBe(false);
    await until(() => !alive(child), 'the child to end', 5_000);
    await client.shutdown();
    expect(await holder.exited).toBe(0);
    expect(existsSync(recordPath(switchboardFolder))).toBe(false);
  }, 60_000);

  it('ends a program by closing its terminal, so its hang-up handler runs, before any tree kill', async () => {
    const switchboardFolder = newSwitchboardFolder();
    const holder = startHolder(switchboardFolder);
    const found = await record(switchboardFolder, holder);
    const client = await HolderClient.connect({ port: found.port, token: found.token });
    const marker = join(switchboardFolder, 'hangup.txt');
    // Node.js reports a closed console on Windows, and a hang-up elsewhere, as SIGHUP. The handler's cleanup takes 1.5 s, and the kill comes
    // as soon as the program is ready, soon after it started.
    const program = `process.on('SIGHUP', () => { require('fs').writeFileSync(${JSON.stringify(marker)}, 'hangup'); setTimeout(() => process.exit(7), 1500); }); process.stdout.write('ready\\n'); setInterval(() => {}, 1000);`;
    const { pid } = await client.spawn({ session: 's1', label: 'item 1', ...nodeProgram(program) });

    pids.push(pid);
    await until(async () => (await client.screen('s1')).head.includes('ready'), 'the program output');
    expect(await client.kill('s1')).toBe(7);
    expect(readFileSync(marker, 'utf8')).toBe('hangup');
    await client.shutdown();
    expect(await holder.exited).toBe(0);
  }, 30_000);

  it("ends a program killed as soon as it has started, before it could see its terminal close, without waiting out the close's grace", async () => {
    const switchboardFolder = newSwitchboardFolder();
    const holder = startHolder(switchboardFolder);
    const found = await record(switchboardFolder, holder);
    const client = await HolderClient.connect({ port: found.port, token: found.token });

    let counted = 0;

    // The path each kill took is read from the holder's log, not from the time it took, which load stretches. A kill whose pseudo-console
    // wrote no first output within the grace took the fallback and does not count; one that waited out the grace after its close fails the
    // test. A close at the first output can be lost while the program is still connecting (mechanics M181); its tree kill comes sooner.
    for (let n = 1; counted < 3 && n <= 6; n++) {
      const session = `s${n}`;
      const { pid } = await client.spawn({ session, label: 'item 1', ...nodeProgram('setInterval(() => {}, 1000);') });

      pids.push(pid);
      await client.kill(session);
      expect(alive(pid)).toBe(false);
      expect(holder.output(), holder.output()).not.toContain(`Session ${session} did not exit within ${CLOSE_GRACE_MS / 1000} s of`);
      counted += holder.output().includes(`Session ${session} showed no output within`) ? 0 : 1;
    }

    expect(counted, holder.output()).toBe(3);

    await client.shutdown();
    expect(await holder.exited).toBe(0);
  }, 60_000);

  it("answers a full scrollback's snapshot of a program's output, asked for as soon as the program has printed it, within the client's own 5-second deadline", async () => {
    const switchboardFolder = newSwitchboardFolder();

    const holder = startHolder(switchboardFolder);
    const found = await record(switchboardFolder, holder);
    // The default deadline: no caller adds a wait of its own.
    const client = await HolderClient.connect({ port: found.port, token: found.token });
    const printed = join(switchboardFolder, 'printed.txt');
    const number = (n: number) => String(n).padStart(6, '0');
    const last = SCROLLBACK_LINES + 1_999;
    // Coloured, bold and underlined lines, 2,000 more than the scrollback keeps; the file says the program has written them all.
    const program = `const line = (n) => '\\u001b[3' + (n % 8) + 'm' + String(n).padStart(6, '0') + ' ' + '\\u2588\\u2593 coloured output '.repeat(9) + '\\u001b[0m\\u001b[1;4m bold\\u001b[0m\\r\\n';
      for (let n = 0; n <= ${last}; n += 500) process.stdout.write(Array.from({ length: Math.min(500, ${last} + 1 - n) }, (_, k) => line(n + k)).join(''));
      process.stdout.write('', () => require('fs').writeFileSync(${JSON.stringify(printed)}, 'printed'));
      setInterval(() => {}, 1000);`;

    await client.spawn({ session: 's1', label: 'item 1', ...nodeProgram(program), cols: 200, rows: 50 });
    await until(() => existsSync(printed), 'the program to print its output', 60_000);

    // The holder can still be reading and parsing the output when the first snapshot is asked for, and the pseudo-terminal can pass on the
    // last lines later, so the test asks again until it has them; every answer must come within the deadline.
    const elapsedMs: number[] = [];
    const deadline = Date.now() + 60_000;
    let snapshots: [Awaited<ReturnType<HolderClient['snapshot']>>, Awaited<ReturnType<HolderClient['snapshot']>>, Awaited<ReturnType<HolderClient['screen']>>];

    do {
      const askedAt = performance.now();

      snapshots = await Promise.all([client.snapshot('s1', SCROLLBACK_LINES), client.snapshot('s1', 0), client.screen('s1')]);
      elapsedMs.push(performance.now() - askedAt);
    } while (!snapshots[0].data.includes(number(last)) && Date.now() < deadline);

    const [full, screen, plain] = snapshots;

    expect(full.data).toContain(number(last));
    expect(full.data).toContain(number(2_000 + 50));
    expect(screen.data.length).toBeLessThan(full.data.length);
    expect(plain.text).toContain(number(last));
    expect(Math.max(...elapsedMs)).toBeLessThan(5_000);
    await client.kill('s1');
    client.close();
  }, 150_000);

  it('exits by itself after the idle time with no live session, whatever clients are connected', async () => {
    const switchboardFolder = newSwitchboardFolder();
    const holder = startHolder(switchboardFolder, ['--idle-exit-ms=1500']);
    const found = await record(switchboardFolder, holder);
    const client = await HolderClient.connect({ port: found.port, token: found.token });

    await client.watch(() => undefined);
    expect(await holder.exited).toBe(0);
    expect(existsSync(recordPath(switchboardFolder))).toBe(false);
  }, 30_000);

  it('stays up past the idle time while a session is live, and exits that long after its last one ends', async () => {
    const switchboardFolder = newSwitchboardFolder();
    const holder = startHolder(switchboardFolder, ['--idle-exit-ms=1500']);
    const found = await record(switchboardFolder, holder);
    // The holder starts its idle wait as it writes its record, so without a live session it would exit by this time.
    const idleEnd = Date.now() + 1500;
    const client = await HolderClient.connect({ port: found.port, token: found.token });

    await client.spawn({ session: 's1', label: 'item 1', ...nodeProgram('setInterval(() => {}, 1000)') });
    // A negative check: the holder is still up half a second past the idle time.
    await new Promise((resolve) => setTimeout(resolve, Math.max(0, idleEnd + 500 - Date.now())));
    expect(alive(holder.pid)).toBe(true);
    await client.kill('s1');

    const killedAt = Date.now();

    expect(await holder.exited).toBe(0);
    expect(Date.now() - killedAt).toBeGreaterThanOrEqual(1400);
  }, 30_000);

  // node-pty ends a session's output thread only in kill(), which the holder never calls (mechanics M168).
  it.skipIf(process.platform !== 'win32')("frees each ended session's output thread on Windows, whether the program exits or is killed", async () => {
    const switchboardFolder = newSwitchboardFolder();
    const holder = startHolder(switchboardFolder);
    const found = await record(switchboardFolder, holder);
    const client = await HolderClient.connect({ port: found.port, token: found.token });
    const threads = (): number => Number(execFileSync('pwsh', ['-NoProfile', '-Command', `(Get-Process -Id ${holder.pid}).Threads.Count`]).toString().trim());
    const ended = async (session: string): Promise<void> =>
      until(async () => (await client.list()).some((entry) => entry.session === session && entry.exitedAt !== null), `session ${session} to end`, 20_000);
    const exiting = nodeProgram("process.stdout.write('ready\\n'); setTimeout(() => process.exit(0), 300);");
    const waiting = nodeProgram("process.stdout.write('ready\\n'); setInterval(() => {}, 1000);");

    // One session first, so the threads node-pty and the holder start once are in the baseline.
    await client.spawn({ session: 'warm', label: 'warm', ...exiting });
    await ended('warm');
    await new Promise((resolve) => setTimeout(resolve, 3_000));

    const before = threads();

    // Programs that exit together by themselves, and others the holder ends together (mechanics M169).
    await Promise.all(['a1', 'a2', 'a3'].map((session) => client.spawn({ session, label: session, ...exiting })));
    await Promise.all(['a1', 'a2', 'a3'].map((session) => ended(session)));
    await Promise.all(['b1', 'b2', 'b3'].map((session) => client.spawn({ session, label: session, ...waiting })));
    await Promise.all(['b1', 'b2', 'b3'].map((session) => until(async () => (await client.screen(session)).head.includes('ready'), `session ${session} to start`)));

    // Each live session has its own output thread, so the count would show them kept.
    expect(threads()).toBeGreaterThanOrEqual(before + 3);

    await Promise.all(['b1', 'b2', 'b3'].map((session) => client.kill(session)));

    // node-pty ends the Worker a second after its dispose, which comes a second after the program's last output.
    let after = threads();

    await until(() => (after = threads()) <= before + 1, 'the output threads of the ended sessions to end', 15_000).catch(() => {
      throw new Error(`The ended sessions kept their threads: ${before} before, ${after} after.`);
    });
    await client.shutdown();
    expect(await holder.exited).toBe(0);
  }, 90_000);

  it('leaves the lock to a holder too busy to accept connections, and exits', async () => {
    const switchboardFolder = newSwitchboardFolder();
    const address = holderLockAddress(switchboardFolder);
    // A holder whose event loop is blocked: the OS accepts the first few connections for it (four pipe instances on Windows, the backlog
    // on Linux), and the next one waits on Windows and is refused with EAGAIN on Linux.
    const hung = spawn(process.execPath, ['-e', "require('node:net').createServer().listen({ path: process.env.ADDRESS, backlog: 1 }, () => process.send('ready', () => { for (;;); }))"], {
      env: { ...process.env, ADDRESS: address },
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    });

    children.push(hung);
    await new Promise((resolve) => hung.once('message', resolve));

    for (let connection = 0; connection < 8; connection++) {
      await answers(address, 500);
    }

    const second = startHolder(switchboardFolder);

    expect(await second.exited).toBe(0);
    expect(existsSync(recordPath(switchboardFolder))).toBe(false);

    if (process.platform !== 'win32') {
      expect(existsSync(address)).toBe(true);
    }
  }, 30_000);

  it('lets a new holder take over after a forced exit left the record behind', async () => {
    const switchboardFolder = newSwitchboardFolder();
    const first = startHolder(switchboardFolder);

    await record(switchboardFolder, first, 'The first holder');
    first.kill();
    await first.exited;
    expect(existsSync(recordPath(switchboardFolder))).toBe(true);

    const second = startHolder(switchboardFolder);
    const found = await record(switchboardFolder, second, 'The second holder');

    expect(found.pid).toBe(second.pid);
  }, 30_000);
});
