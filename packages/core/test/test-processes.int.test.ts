import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { endTestProcesses, processesUnder } from '../../../tools/test-processes.mjs';

const TOOLS = join(import.meta.dirname, '..', '..', '..', 'tools');
const folders: string[] = [];
const pids: number[] = [];

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

afterEach(() => {
  for (const pid of pids.splice(0)) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Ended already.
    }
  }

  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

function folder(name: string): string {
  const path = mkdtempSync(join(tmpdir(), name));

  folders.push(path);
  return path;
}

/**
 * A script that stands for a holder: it starts a child of its own whose command line names no test folder, as a holder starts the
 * programs it runs, writes both ids to `pidsFile` and runs until it is ended.
 */
function holderSource(pidsFile: string): string {
  return `const { spawn } = require('node:child_process');
const program = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
require('node:fs').writeFileSync(${JSON.stringify(pidsFile)}, JSON.stringify([process.pid, program.pid]));
setInterval(() => {}, 1000);
`;
}

/** The ids the holder script wrote to `pidsFile`, once it ran. */
async function started(pidsFile: string): Promise<number[]> {
  for (const deadline = Date.now() + 10_000; Date.now() < deadline; await new Promise((resolve) => setTimeout(resolve, 50))) {
    if (existsSync(pidsFile)) {
      const found = JSON.parse(readFileSync(pidsFile, 'utf8')) as number[];

      pids.push(...found);
      return found;
    }
  }

  throw new Error(`No process wrote ${pidsFile}.`);
}

/** Starts the holder script in `dir` detached, as the server starts its holder, answering the file it writes its ids to. */
function startHolder(dir: string): string {
  const script = join(dir, 'holder.cjs');

  writeFileSync(script, holderSource(join(dir, 'pids.json')));

  const child = spawn(process.execPath, [script], { detached: true, stdio: 'ignore', windowsHide: true });

  pids.push(child.pid!);
  child.unref();
  return join(dir, 'pids.json');
}

describe('endTestProcesses', () => {
  it("fails a test whose holder outlived it, after ending the holder and the programs it runs, and leaves other folders' processes running", async () => {
    const mine = folder('test-processes-');
    const other = folder('test-processes-other-');
    const [holder, program] = await started(startHolder(mine));
    const [otherHolder] = await started(startHolder(other));

    // On Windows the detached holder's console host is ended with it.
    await expect(endTestProcesses([mine])).rejects.toThrow(new RegExp(`^The test left [23] process\\(es\\) running from its folders, now ended: (?=[^]*\\n${holder} )(?=[^]*\\n${program} )`));
    expect([alive(holder!), alive(program!), alive(otherHolder!)]).toEqual([false, false, true]);
    // Nothing is left, so a test that ended its own processes passes.
    await expect(endTestProcesses([mine])).resolves.toBeUndefined();
  }, 30_000);

  it('ends and reports a child a holder starts while the teardown waits for it to exit', async () => {
    const mine = folder('test-processes-');
    const lateFile = join(mine, 'late.json');
    const script = join(mine, 'holder.cjs');

    // A holder that starts a program half a second later, within the time the teardown lets an ended process finish exiting.
    writeFileSync(
      script,
      `${holderSource(join(mine, 'pids.json'))}setTimeout(() => {
  const late = require('node:child_process').spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
  require('node:fs').writeFileSync(${JSON.stringify(lateFile)}, JSON.stringify(late.pid));
}, 500);
`,
    );

    const child = spawn(process.execPath, [script], { detached: true, stdio: 'ignore', windowsHide: true });

    pids.push(child.pid!);
    child.unref();
    await started(join(mine, 'pids.json'));
    await expect(endTestProcesses([mine])).rejects.toThrow(/^The test left/);

    const late = JSON.parse(readFileSync(lateFile, 'utf8')) as number;

    pids.push(late);
    expect(alive(late)).toBe(false);
  }, 30_000);

  // On Windows the program ends with the holder: Node puts the processes it starts, other than detached ones, in a job that ends them
  // with it.
  it.skipIf(process.platform === 'win32')("ends and reports the program of a holder the test killed, found before the kill, although its command line names no test folder", async () => {
    const mine = folder('test-processes-');
    const [holder, program] = await started(startHolder(mine));
    const earlier = processesUnder([mine]);

    expect(earlier.map((entry) => entry.pid)).toEqual(expect.arrayContaining([holder, program]));
    process.kill(holder!, 'SIGKILL');
    await vi.waitFor(() => expect(alive(holder!)).toBe(false));
    expect(processesUnder([mine]).map((entry) => entry.pid)).not.toContain(program);
    await expect(endTestProcesses([mine], earlier)).rejects.toThrow(new RegExp(`now ended: [^]*\\n${program} `));
    expect(alive(program!)).toBe(false);
  }, 30_000);
});
describe('testTemp', () => {
  it('ends the processes still running from the run folder once the run is terminated, running no exit handler, and removes the folder', async () => {
    const base = folder('test-temp-base-');
    const pidsFile = join(base, 'pids.json');
    const runFile = join(base, 'run.txt');

    // A run that loads tools/vitest-temp.ts, with its types stripped by Node, starts a holder in its folder and is terminated, as npm on
    // Windows terminates a run on Ctrl+C.
    writeFileSync(join(base, 'holder.cjs'), holderSource(pidsFile));
    writeFileSync(
      join(base, 'run.mjs'),
      `import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const { testTemp } = await import(${JSON.stringify(pathToFileURL(join(TOOLS, 'vitest-temp.ts')).href)});

const dir = join(testTemp(${JSON.stringify(base)}).TEMP, 'holder-x');

mkdirSync(dir);
writeFileSync(${JSON.stringify(runFile)}, dir);
copyFileSync(${JSON.stringify(join(base, 'holder.cjs'))}, join(dir, 'holder.cjs'));
spawn(process.execPath, [join(dir, 'holder.cjs')], { detached: true, stdio: 'ignore', windowsHide: true }).unref();

const pause = new Int32Array(new SharedArrayBuffer(4));

for (const deadline = Date.now() + 10_000; !existsSync(${JSON.stringify(pidsFile)}) && Date.now() < deadline; ) Atomics.wait(pause, 0, 0, 50);
process.kill(process.pid, 'SIGKILL');
`,
    );

    const run = spawnSync(process.execPath, [join(base, 'run.mjs')], { encoding: 'utf8', windowsHide: true });

    expect(run.stderr).toBe('');

    const [holder, program] = await started(pidsFile);
    const runFolder = dirname(readFileSync(runFile, 'utf8'));

    expect(basename(runFolder)).toMatch(new RegExp(`^run-${run.pid}-`));
    await vi.waitFor(() => expect([alive(holder!), alive(program!), existsSync(runFolder)]).toEqual([false, false, false]), { timeout: 15_000, interval: 100 });
  }, 30_000);
});
