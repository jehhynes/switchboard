import { closeSync, existsSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseHolderRecord, recordPath } from '../record.js';
import { removeRecord, writeRecord } from '../writeRecord.js';

const folders: string[] = [];

afterEach(() => {
  for (const folder of folders.splice(0)) {
    rmSync(folder, { recursive: true, force: true });
  }
});

function volantFolderWithRecord(): string {
  const folder = mkdtempSync(join(tmpdir(), 'holder-record-'));

  folders.push(folder);
  writeFileSync(recordPath(folder), JSON.stringify({ ...next, pid: 1, port: 4000 }));

  return folder;
}

const next = { protocol: 1, build: 'b', port: 5000, token: 'ab', pid: 7, startedAt: '2026-11-18T00:00:00.000Z' };

describe('writeRecord', () => {
  it('replaces the record of a holder ended by force while a reader holds that record open, once the reader closes it', async () => {
    const folder = volantFolderWithRecord();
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
    const folder = volantFolderWithRecord();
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

/**
 * Another process holding the record open for reading without sharing deletion, as .NET's File.OpenRead does; Node cannot open a file so, since
 * libuv always shares deletion, which is why the server's own reads never refuse it.
 */
async function readerRefusingDelete(path: string): Promise<{ close: () => Promise<void> }> {
  const child = spawn('pwsh', ['-NoProfile', '-NonInteractive', '-Command', `$f = [IO.File]::Open($env:RECORD, 'Open', 'Read', 'Read'); 'open'; [Console]::In.ReadLine()`], { env: { ...process.env, RECORD: path }, stdio: ['pipe', 'pipe', 'inherit'] });
  const exited = new Promise((resolve) => child.once('exit', resolve));

  await new Promise((resolve, reject) => {
    child.stdout.once('data', resolve);
    child.once('exit', () => reject(new Error('The reader exited before it opened the record.')));
  });

  let open = true;

  return {
    close: async () => {
      if (open) {
        open = false;
        child.stdin.end('\n');
        await exited;
      }
    },
  };
}

describe('removeRecord', () => {
  it.skipIf(process.platform !== 'win32')('removes the record once a reader that does not share deletion closes it', async () => {
    const folder = volantFolderWithRecord();
    const reader = await readerRefusingDelete(recordPath(folder));

    try {
      await removeRecord(folder, 1, { sleep: reader.close });
    } finally {
      await reader.close();
    }

    expect(readdirSync(folder)).toEqual([]);
  });

  it.skipIf(process.platform !== 'win32')('gives up when such a reader holds the record open past the retry time, leaving the record', async () => {
    const folder = volantFolderWithRecord();
    const reader = await readerRefusingDelete(recordPath(folder));
    let now = 0;

    // Each wait passes any retry time: on Node 26 each refused removal itself takes about 100 ms, which the fake clock does not count.
    try {
      await expect(removeRecord(folder, 1, { now: () => now, sleep: async () => void (now += 60_000) })).rejects.toMatchObject({ code: 'EPERM' });
    } finally {
      await reader.close();
    }

    expect(readdirSync(folder)).toEqual(['holder.json']);
  });

  it("keeps another holder's record, and finds nothing to remove when there is no record", async () => {
    const folder = volantFolderWithRecord();

    await removeRecord(folder, 2);
    expect(parseHolderRecord(readFileSync(recordPath(folder), 'utf8'))?.pid).toBe(1);

    await removeRecord(folder, 1);
    expect(readdirSync(folder)).toEqual([]);
    await expect(removeRecord(folder, 1)).resolves.toBeUndefined();
  });
});
