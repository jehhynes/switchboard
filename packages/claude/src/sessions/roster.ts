import type { Exec } from '../exec.js';
import { claudeEnvironment, failureOf } from '../exec.js';

/** One `claude agents --json` entry: a live Claude session, with its process when it has one. */
export interface RosterEntry {
  sessionId: string;
  pid?: number;
}

const ROSTER_TIMEOUT_MS = 15_000;

export type RosterResult = { entries: RosterEntry[] } | { error: string };

/** `claude agents --json`, which confirms a held process's new session ID after `/clear`, `/branch` or `/resume` (mechanics M67). */
export async function readRoster(claudePath: string, exec: Exec): Promise<RosterResult> {
  const result = await exec(claudePath, ['agents', '--json'], { timeoutMs: ROSTER_TIMEOUT_MS, env: claudeEnvironment(claudePath) });

  if (result.code !== 0) {
    return { error: failureOf(claudePath, result, ROSTER_TIMEOUT_MS) };
  }

  try {
    const entries: unknown = JSON.parse(result.stdout);

    return Array.isArray(entries) ? { entries: entries as RosterEntry[] } : { error: 'claude agents returned an unexpected response.' };
  } catch {
    return { error: 'claude agents returned output that is not JSON.' };
  }
}
