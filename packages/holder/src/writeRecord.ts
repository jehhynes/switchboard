import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { parseHolderRecord, recordPath } from './record.js';
import type { HolderRecord } from './record.js';

/** How long a write or removal retries while a reader holds the record open: Windows refuses to replace an open file, or to delete one opened without delete sharing. */
const OPEN_RETRY_MS = 5_000;
const OPEN_RETRY_INTERVAL_MS = 50;
const OPEN_ERRORS = ['EPERM', 'EACCES', 'EBUSY'];

interface Clock {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

const realClock: Clock = { now: () => Date.now(), sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) };

/** Runs `action` until no reader holding the record open refuses it, or the retry time passes. */
async function whileOpen(action: () => void, clock: Partial<Clock>): Promise<void> {
  const { now, sleep } = { ...realClock, ...clock };

  for (const until = now() + OPEN_RETRY_MS; ; await sleep(OPEN_RETRY_INTERVAL_MS)) {
    try {
      action();
      return;
    } catch (error) {
      if (!OPEN_ERRORS.includes((error as NodeJS.ErrnoException).code ?? '') || now() >= until) {
        throw error;
      }
    }
  }
}

/**
 * Writes the record whole, through a temporary file, so a reader never sees part of it. The record a holder ended by force left behind is
 * replaced once no reader, such as the server polling for it, holds it open.
 */
export async function writeRecord(switchboardFolder: string, record: HolderRecord, clock: Partial<Clock> = {}): Promise<void> {
  const path = recordPath(switchboardFolder);
  const temporary = `${path}.${process.pid}.tmp`;

  writeFileSync(temporary, JSON.stringify(record, null, 2), { mode: 0o600 });

  try {
    await whileOpen(() => renameSync(temporary, path), clock);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

/** Removes the record only while it is the given holder's, so a successor's record stays, once no reader holds it open. */
export async function removeRecord(switchboardFolder: string, pid: number, clock: Partial<Clock> = {}): Promise<void> {
  const path = recordPath(switchboardFolder);

  await whileOpen(() => {
    let text: string;

    try {
      text = readFileSync(path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return;
      throw error;
    }

    if (parseHolderRecord(text)?.pid === pid) {
      rmSync(path, { force: true });
    }
  }, clock);
}
