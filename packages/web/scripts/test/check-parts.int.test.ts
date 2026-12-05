// @vitest-environment node
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { expect, it } from 'vitest';

const PARTS = fileURLToPath(new URL('../check-parts.mjs', import.meta.url));

it('exits only once a piped stdout has taken a part output of a megabyte and the summary after it', async () => {
  // The parent prints one part's megabyte of output through runParts, then its summary, and exits, all into a pipe this test reads slowly.
  // Only a Linux pipe takes writes later, so only there does an exit without waiting drop output (about 219 kB of the megabyte reached the
  // reader in a run with Node 20); on Windows the test passes either way.
  const parent = `
    const { runParts, exitAfterOutput } = await import(${JSON.stringify(pathToFileURL(PARTS).href)});
    const failed = await runParts('-e', ['process.stdout.write("x".repeat(1_000_000))'], [{ name: 'big', args: [] }], { jobs: 1 });
    await exitAfterOutput(failed.length, 'summary\\n');
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', parent], { stdio: ['ignore', 'pipe', 'inherit'] });
  const chunks: Buffer[] = [];

  child.stdout.on('data', (chunk: Buffer) => {
    chunks.push(chunk);
    child.stdout.pause();
    setTimeout(() => child.stdout.resume(), 5);
  });
  const code = await new Promise((done) => child.on('close', done));
  const output = Buffer.concat(chunks).toString();

  expect(code).toBe(0);
  expect(output.match(/x/g)?.length).toBe(1_000_000);
  expect(output.endsWith('summary\n')).toBe(true);
}, 30_000);
