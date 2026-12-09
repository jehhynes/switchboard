import { closeSync, existsSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseHolderRecord, recordPath } from '../record.js';
import { writeRecord } from '../writeRecord.js';

const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

function switchboardFolderWithRecord(): string {
  const folder = mkdtempSync(join(tmpdir(), 'holder-record-'));

  folders.push(folder);
  writeFileSync(recordPath(folder), JSON.stringify({ ...next, pid: 1, port: 4000 }));

  return folder;
}

const next = { protocol: 1, build: 'b', port: 5000, token: 'ab', pid: 7, startedAt: '2026-11-18T00:00:00.000Z' };

describe('writeRecord', () => {
  it('replaces the record of a holder ended by force while a reader holds that record open, once the reader closes it', async () => {
    const folder = switchboardFolderWithRecord();
    // A client polling for the record, as the server does while it starts a holder; Windows refuses to replace a file open for reading.
    const reader = openSync(recordPath(folder), 'r');
    let open = true;
    const closeReader = async (): Promise<void> => {
      if (open) {
        closeSync(reader);
        open = false;
      }
    };

    try {
      await writeRecord(folder, next, { sleep: closeReader });
    } finally {
      await closeReader();
    }

    expect(parseHolderRecord(readFileSync(recordPath(folder), 'utf8'))).toEqual(next);
    expect(readdirSync(folder)).toEqual(['holder.json']);
  });

  // Elsewhere a rename replaces a file that is open.
  it.skipIf(process.platform !== 'win32')('gives up when a reader holds the record open past the retry time, leaving that record and no temporary file', async () => {
    const folder = switchboardFolderWithRecord();
    const reader = openSync(recordPath(folder), 'r');
    let now = 0;

    try {
      await expect(writeRecord(folder, next, { now: () => now, sleep: async (ms) => void (now += ms) })).rejects.toMatchObject({ code: 'EPERM' });
    } finally {
      closeSync(reader);
    }

    expect(parseHolderRecord(readFileSync(recordPath(folder), 'utf8'))?.pid).toBe(1);
    expect(readdirSync(folder)).toEqual(['holder.json']);
    expect(existsSync(recordPath(folder))).toBe(true);
  });
});
