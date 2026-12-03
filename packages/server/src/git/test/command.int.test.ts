import { tmpdir } from 'node:os';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { nodeGit } from '../command.js';
import { isolateGit, removeRepos } from '../../changes/test/gitFixture.js';

beforeAll(() => isolateGit());
afterAll(() => removeRepos());

const gitTimeout = { timeout: process.platform === 'win32' ? 30_000 : 10_000 };

describe('nodeGit', () => {
  it('stops git at its deadline and answers at once', gitTimeout, async () => {
    const started = Date.now();
    // A shell alias that outlives the deadline.
    const result = await nodeGit(['-c', 'alias.wait=!sleep 5', 'wait'], tmpdir(), { timeoutMs: 300 });

    expect(result).toEqual({ code: null, stdout: Buffer.alloc(0), stderr: 'git timed out after 300 ms.', tooLarge: false });
    expect(Date.now() - started).toBeLessThan(3_000);
  });

  it('stops git once its output passes maxBytes and keeps the first maxBytes', gitTimeout, async () => {
    const whole = await nodeGit(['--version'], tmpdir());

    expect(whole).toMatchObject({ code: 0, tooLarge: false });
    expect(whole.stdout.toString('utf8')).toMatch(/^git version /);

    const cut = await nodeGit(['--version'], tmpdir(), { maxBytes: 5 });

    expect(cut).toEqual({ code: null, stdout: Buffer.from('git v'), stderr: 'git output passed 5 bytes.', tooLarge: true });
  });

  it("answers git's own failure with its exit code and message", gitTimeout, async () => {
    const result = await nodeGit(['rev-parse', '--git-dir'], tmpdir());

    expect(result.code).toBe(128);
    expect(result.stderr).toMatch(/not a git repository/);
  });
});
