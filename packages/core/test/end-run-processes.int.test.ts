import { fork } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { expect, it, vi } from 'vitest';

function startFixture(file: string, source: string, ci?: string) {
  writeFileSync(file, `
const exit = () => process.exit(0);
process.once('message', exit);
process.once('disconnect', exit);
${source}
`);
  const child = fork(file, [], {
    env: { ...process.env, CI: ci },
    execArgv: ['--disable-warning=MODULE_TYPELESS_PACKAGE_JSON'],
    silent: true,
    windowsHide: true,
  });
  const closed = once(child, 'close');
  let output = '';

  for (const stream of [child.stdout!, child.stderr!]) {
    stream.setEncoding('utf8').on('data', (chunk: string) => { output += chunk; });
  }

  return {
    child,
    ready: Promise.race([
      once(child, 'message').then(([message]) => message as string),
      closed.then(() => { throw new Error(`Fixture exited before it was ready.\n${output}`); }),
    ]),
    output: () => output,
    close: () => {
      if (child.connected) child.send('exit');
      return closed;
    },
  };
}

function startRun(base: string, ci?: string, setup = '') {
  return startFixture(join(base, 'run.mjs'), `
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { testTemp } from ${JSON.stringify(new URL('../../../tools/vitest-temp.ts', import.meta.url).href)};
const runFolder = testTemp(${JSON.stringify(base)}).TEMP;
${setup}
process.send(runFolder);
`, ci);
}

function remove(base: string): void {
  rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

it.each([
  { title: 'fails the CI run and prints the process it left running', ci: 'true', status: 1 },
  { title: 'only writes the leftover report for a local run', ci: undefined, status: 0 },
])('$title', async ({ ci, status }) => {
  const base = mkdtempSync(join(tmpdir(), 'end-run-'));
  const run = startRun(base, ci);

  try {
    const runFolder = await run.ready;
    const survivorFile = join(runFolder, 'survivor.cjs');
    const survivor = startFixture(survivorFile, "process.send('ready');", ci);

    try {
      await survivor.ready;
      expect(await run.close()).toEqual([status, null]);

      const report = join(dirname(runFolder), `left-running-${run.child.pid}.txt`);
      if (!ci) await vi.waitFor(() => expect(existsSync(report)).toBe(true), { timeout: 20_000 });

      const diagnostic = readFileSync(report, 'utf8');
      expect(diagnostic).toContain(`\n${survivor.child.pid} `);
      expect(diagnostic).toContain(survivorFile);
      expect(run.output()).toBe(ci ? diagnostic : '');
      expect(existsSync(survivorFile)).toBe(true);
      expect([survivor.child.exitCode, survivor.child.signalCode]).toEqual([null, null]);
    } finally {
      expect(await survivor.close()).toEqual([0, null]);
    }
  } finally {
    await run.close();
    remove(base);
  }
}, 60_000);

it('passes a clean CI run with a nested run’s detached reporter still active', async () => {
  const base = mkdtempSync(join(tmpdir(), 'end-run-nested-'));
  // The nested local reporter waits for the same process to exit, so it stays alive throughout the CI snapshot.
  const run = startRun(base, 'true', `
const nested = join(runFolder, 'nested');
mkdirSync(nested);
delete process.env.CI;
testTemp(nested);
process.env.CI = 'true';
`);

  try {
    const runFolder = await run.ready;

    expect(await run.close(), run.output()).toEqual([0, null]);
    expect(run.output()).toBe('');
    expect(existsSync(runFolder)).toBe(false);
    expect(existsSync(join(dirname(runFolder), `left-running-${run.child.pid}.txt`))).toBe(false);
  } finally {
    await run.close();
    remove(base);
  }
}, 60_000);
