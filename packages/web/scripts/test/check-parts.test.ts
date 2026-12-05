import type { ChildProcess } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { expect, it } from 'vitest';
import { runParts } from '../check-parts.mjs';

/** A child process stub: its output and its end come when the test sends them. */
class Child extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  constructor(readonly args: string[]) {
    super();
  }
}

function harness() {
  const started: Child[] = [];
  const printed: string[] = [];
  const spawn = (_command: string, args: string[]) => {
    const child = new Child(args);

    started.push(child);
    return child as unknown as ChildProcess;
  };

  return { started, printed, spawn, print: (text: string) => printed.push(text) };
}

const parts = ['a', 'b', 'c'].map((name) => ({ name, args: ['--part', name] }));
const tick = () => new Promise((done) => setImmediate(done));

it('runs at most jobs parts at once, starting each with the shared and its own arguments, and prints each whole as it ends', async () => {
  const { started, printed, spawn, print } = harness();
  const run = runParts('check.mjs', ['--report'], parts, { jobs: 2, spawn, print, now: () => 0 });

  await tick();
  expect(started.map((child) => child.args)).toEqual([
    ['check.mjs', '--report', '--part', 'a'],
    ['check.mjs', '--report', '--part', 'b'],
  ]);
  started[1]!.stdout.emit('data', 'ok   b one\n');
  started[0]!.stdout.emit('data', 'ok   a one\n');
  started[1]!.stderr.emit('data', 'b warned\n');
  started[1]!.stdout.emit('data', 'ok   b two\n');
  expect(printed).toEqual([]);
  started[1]!.emit('close', 0, null);
  await tick();
  expect(printed).toEqual(['---- b: 0 s, passed\nok   b one\nb warned\nok   b two\n']);
  expect(started.map((child) => child.args.at(-1))).toEqual(['a', 'b', 'c']);
  started[2]!.emit('close', 0, null);
  started[0]!.emit('close', 0, null);
  await expect(run).resolves.toEqual([]);
  expect(printed.slice(1)).toEqual(['---- c: 0 s, passed\n', '---- a: 0 s, passed\nok   a one\n']);
});

it('answers the parts that exited non-zero, were ended by a signal or could not start, and times each', async () => {
  const { started, printed, spawn, print } = harness();
  let clock = 0;
  const run = runParts('check.mjs', [], parts, { jobs: 3, spawn, print, now: () => clock });

  await tick();
  clock = 61_400;
  started[0]!.stdout.emit('data', 'FAIL a\n');
  started[0]!.emit('close', 1, null);
  started[1]!.emit('close', null, 'SIGTERM');
  started[2]!.emit('error', Object.assign(new Error('spawn failed'), { code: 'ENOENT' }));
  started[2]!.emit('close', -2, null);
  await expect(run).resolves.toEqual(['a', 'b', 'c']);
  expect(printed).toEqual(['---- a: 61 s, exit 1\nFAIL a\n', '---- b: 61 s, did not finish\nended by SIGTERM\n', '---- c: 61 s, did not finish\ncould not start: ENOENT\n']);
});

it('answers no failure when every part passes', async () => {
  const { started, spawn, print } = harness();
  const run = runParts('check.mjs', [], parts, { jobs: 8, spawn, print });

  await tick();
  expect(started).toHaveLength(3);
  for (const child of started) child.emit('close', 0, null);
  await expect(run).resolves.toEqual([]);
});
