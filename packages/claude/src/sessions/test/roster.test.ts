import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { Exec, ExecResult } from '../../exec.js';
import { readRoster } from '../roster.js';
import type { RosterEntry } from '../roster.js';

const AGENTS = readFileSync(join(import.meta.dirname, 'fixtures', 'agents.json'), 'utf8');
const ENTRIES = JSON.parse(AGENTS) as RosterEntry[];

const ran = (patch: Partial<ExecResult>): ExecResult => ({ code: 0, stdout: '', stderr: '', missing: false, timedOut: false, ...patch });

/** Answers each call in turn and fails on an unexpected call. */
function fakeExec(...answers: ExecResult[]) {
  return vi.fn<Exec>(async () => {
    const answer = answers.shift();

    if (answer === undefined) {
      throw new Error('unexpected exec call');
    }

    return answer;
  });
}

describe('roster', () => {
  it('reads entries and fails on a CLI error or bad output', async () => {
    expect(await readRoster('claude', fakeExec(ran({ stdout: AGENTS })))).toEqual({ entries: ENTRIES });
    expect(await readRoster('claude', fakeExec(ran({ code: 1, stderr: 'no' })))).toEqual({ error: 'no' });
    expect(await readRoster('claude', fakeExec(ran({ stdout: '{}' })))).toEqual({ error: 'claude agents returned an unexpected response.' });
    expect(await readRoster('claude', fakeExec(ran({ stdout: 'x' })))).toEqual({ error: 'claude agents returned output that is not JSON.' });
  });
});
