import { renameSync, rmSync, writeFileSync } from 'node:fs';
import { recordPath } from './record.js';
import type { HolderRecord } from './record.js';

/** How long a write retries replacing a record that a reader holds open: Windows refuses to replace an open file. */
const REPLACE_RETRY_MS = 5_000;
const REPLACE_RETRY_INTERVAL_MS = 50;

interface Clock {
  now: () => number;
  sleep: (ms: number) => Promise<void>;
}

const realClock: Clock = { now: () => Date.now(), sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) };

/**
 * Writes the record whole, through a temporary file, so a reader never sees part of it. The record a holder ended by force left behind is
 * replaced once no reader, such as the server polling for it, holds it open.
 */
export async function writeRecord(switchboardFolder: string, record: HolderRecord, clock: Partial<Clock> = {}): Promise<void> {
  const { now, sleep } = { ...realClock, ...clock };
  const path = recordPath(switchboardFolder);
  const temporary = `${path}.${process.pid}.tmp`;

  writeFileSync(temporary, JSON.stringify(record, null, 2), { mode: 0o600 });

  for (const until = now() + REPLACE_RETRY_MS; ; await sleep(REPLACE_RETRY_INTERVAL_MS)) {
    try {
      renameSync(temporary, path);
      return;
    } catch (error) {
      if (!['EPERM', 'EACCES', 'EBUSY'].includes((error as NodeJS.ErrnoException).code ?? '') || now() >= until) {
        rmSync(temporary, { force: true });
        throw error;
      }
    }
  }
}
