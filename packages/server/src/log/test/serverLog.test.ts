import { existsSync, readFileSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, writeFile, appendFile, rename, rm, truncate } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { markServerLog, readServerLog, readLog, readTail, SERVER_LOG_MARKER, SERVER_LOG_WITHHELD, SERVER_LOG_MAX_BYTES } from '../serverLog.js';

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  return { ...fs, open: vi.fn(fs.open) };
});
vi.mock('node:fs', async (original) => {
  const fs = await original<typeof import('node:fs')>();
  return { ...fs, statSync: vi.fn(fs.statSync) };
});

let switchboardFolder: string;
// Every server writes the marker at its start; the tests of what it withholds remove or replace it.
beforeEach(async () => { switchboardFolder = await mkdtemp(join(tmpdir(), 'parity-server-log-')); markServerLog(switchboardFolder); });
afterEach(async () => { await rm(switchboardFolder, { recursive: true, force: true, maxRetries: 5 }); });

describe('the server log tail', () => {
  it('stops after a short read when a large log shrinks after stat', async () => {
    const fs = await import('node:fs/promises');
    const read = vi.fn().mockResolvedValue({ bytesRead: 0 });
    const close = vi.fn();
    const file = { stat: async () => ({ size: 512n * 1024n * 1024n, ino: 1n, birthtimeNs: 0n }), read, close } as unknown as Awaited<ReturnType<typeof fs.open>>;
    vi.mocked(fs.open).mockResolvedValueOnce(file).mockResolvedValueOnce(file);
    expect(await readTail(join(switchboardFolder, 'server.log'), 500)).toMatchObject({ text: '', more: false, limited: false, missing: false });
    expect(read).toHaveBeenCalledTimes(1);
    expect(close).toHaveBeenCalledTimes(1);
    read.mockResolvedValueOnce({ bytesRead: 10 });
    await readTail(join(switchboardFolder, 'server.log'), 500);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('distinguishes missing and empty logs and preserves CRLF, timestamps, UTF-8 and partial final lines', async () => {
    expect(await readTail(join(switchboardFolder, 'server.log'), 2)).toEqual({ text: '', more: false, limited: false, missing: true, file: '', size: 0 });
    await writeFile(join(switchboardFolder, 'server.log'), '');
    expect(await readTail(join(switchboardFolder, 'server.log'), 2)).toMatchObject({ text: '', more: false, limited: false, missing: false });
    await writeFile(join(switchboardFolder, 'server.log'), 'old\r\n2026-11-22T10:00:00Z café\r\npartial');
    expect(await readTail(join(switchboardFolder, 'server.log'), 2)).toMatchObject({ text: '2026-11-22T10:00:00Z café\r\npartial', more: true, limited: false, missing: false });
    expect((await readTail(join(switchboardFolder, 'server.log'), 3)).more).toBe(false);
    await appendFile(join(switchboardFolder, 'server.log'), '\r\n');
    expect((await readTail(join(switchboardFolder, 'server.log'), 1)).text).toBe('partial\r\n');
  });

  it('reads backwards across blocks and sees appends, truncation and rotation on the next read', async () => {
    await writeFile(join(switchboardFolder, 'server.log'), 'old\n'.repeat(40_000) + 'new\nlast\n');
    expect(await readTail(join(switchboardFolder, 'server.log'), 2)).toMatchObject({ text: 'new\nlast\n', more: true, limited: false });
    await appendFile(join(switchboardFolder, 'server.log'), 'appended');
    expect((await readTail(join(switchboardFolder, 'server.log'), 2)).text).toBe('last\nappended');
    await writeFile(join(switchboardFolder, 'server.log'), 'truncated\n');
    expect((await readTail(join(switchboardFolder, 'server.log'), 2)).text).toBe('truncated\n');
    const truncated = await readTail(join(switchboardFolder, 'server.log'), 2);
    expect(truncated.size).toBe(10);
    await rename(join(switchboardFolder, 'server.log'), join(switchboardFolder, 'old.log'));
    await writeFile(join(switchboardFolder, 'server.log'), 'rotated\n');
    const rotated = await readTail(join(switchboardFolder, 'server.log'), 2);
    expect(rotated.text).toBe('rotated\n');
    // A new file has a new identity, so the page starts its view again.
    expect(rotated.file).not.toBe(truncated.file);
    expect(rotated.file).not.toBe('');
  });

  it('bounds a huge line and omits its partial beginning rather than fabricating text', async () => {
    await writeFile(join(switchboardFolder, 'server.log'), 'é'.repeat(SERVER_LOG_MAX_BYTES));
    expect(await readTail(join(switchboardFolder, 'server.log'), 500)).toMatchObject({ text: '', more: true, limited: true, missing: false });
    await appendFile(join(switchboardFolder, 'server.log'), '\nlast\n');
    expect(await readTail(join(switchboardFolder, 'server.log'), 500)).toMatchObject({ text: 'last\n', more: true, limited: true, missing: false });
  });
});

describe('the terminal holder log', () => {
  it('reads holder.log', async () => {
    await writeFile(join(switchboardFolder, 'holder.log'), '2026-11-26T01:00:00.000Z info  Listening\n');
    expect((await readLog(switchboardFolder, 'holder', 10)).text).toBe('2026-11-26T01:00:00.000Z info  Listening\n');
  });
});

describe("server.log's lines from before the cleaned log", () => {
  const log = () => join(switchboardFolder, 'server.log');
  const marker = () => JSON.parse(readFileSync(join(switchboardFolder, SERVER_LOG_MARKER), 'utf8')) as { file: string; cleanFrom: number };
  const OLD = [
    '2026-11-20T10:00:00.000Z session s1: a message waits, the input box holds a draft: "private draft"',
    '    at frame (server.js:1)',
    '2026-11-26T09:59:59.999Z web page: served as https://pc to the Tailscale login someone@example.com',
    '',
  ].join('\n');
  const NEW = '2026-11-26T10:00:00.000Z info  server: started on build b2, listening on 127.0.0.1:1 as pid 1\n2026-11-26T10:00:01.000Z info  page: served on http://127.0.0.1:2/page/\n';

  it('leaves out the bytes before the marker and says so, even for a later line stamped earlier after the clock moved back', async () => {
    await writeFile(log(), OLD);
    await rm(join(switchboardFolder, SERVER_LOG_MARKER));
    markServerLog(switchboardFolder);
    expect(marker().cleanFrom).toBe(Buffer.byteLength(OLD));
    // The clock moved back: by time this line would count as an old build's.
    await appendFile(log(), NEW + '2026-11-25T00:00:00.000Z info  server: clock moved back\n');
    const tail = await readServerLog(switchboardFolder, 10);
    expect(tail).toMatchObject({ more: false, earlierWithheld: true });
    expect(tail.text).toBe(NEW + '2026-11-25T00:00:00.000Z info  server: clock moved back\n');
    expect(tail.text).not.toMatch(/private draft|someone@example.com|frame/);
    // A read within the new lines still has more before it.
    expect(await readServerLog(switchboardFolder, 1)).toMatchObject({ text: '2026-11-25T00:00:00.000Z info  server: clock moved back\n', more: true, earlierWithheld: true });
    // A later start keeps the marker.
    const kept = marker();
    markServerLog(switchboardFolder);
    expect(marker()).toEqual(kept);
    // The holder log is not cut by the server's marker.
    await writeFile(join(switchboardFolder, 'holder.log'), '2026-11-20T10:00:00.000Z Listening\n');
    expect(await readLog(switchboardFolder, 'holder', 10)).toMatchObject({ text: '2026-11-20T10:00:00.000Z Listening\n' });
    expect((await readLog(switchboardFolder, 'holder', 10)).earlierWithheld).toBeUndefined();
  });

  it('gives all of a rotated server.log, created after the marker, and nothing of one cut shorter, which keeps its start', async () => {
    await writeFile(log(), OLD);
    await rm(join(switchboardFolder, SERVER_LOG_MARKER));
    markServerLog(switchboardFolder);
    await rename(log(), join(switchboardFolder, 'server.log.1'));
    await writeFile(log(), NEW);
    const rotated = await readServerLog(switchboardFolder, 10);
    expect(rotated.text).toBe(NEW);
    expect(rotated.earlierWithheld).toBeUndefined();
    await rm(log());
    await rename(join(switchboardFolder, 'server.log.1'), log());
    expect((await readServerLog(switchboardFolder, 10)).text).toBe('');
    // Cutting the same file keeps its old start.
    await truncate(log(), 40);
    expect(await readServerLog(switchboardFolder, 10)).toMatchObject({ text: '', more: false, earlierWithheld: true });
    await appendFile(log(), 'after the cut\n');
    expect((await readServerLog(switchboardFolder, 10)).text).toBe('');
  });

  // Two file IDs observed for server.log and the file created under its name after a rename; NTFS gave the second the first's birth time. As
  // numbers they are equal, and neither is exact.
  const [first, second] = [0x1d800000016d061n, 0x1d800000016d065n];
  const born = 1_764_547_200_123_456_789n;
  /** A real file's stats with the inode `ino` and the birth time both files share. */
  const asFile = <T extends { ino: number | bigint }>(stat: T, ino: bigint): T =>
    Object.assign(stat, typeof stat.ino === 'bigint' ? { ino, birthtimeNs: born, birthtimeMs: born / 1_000_000n } : { ino: Number(ino), birthtimeMs: Number(born) / 1e6 });
  /** The next open of a file reports `ino` as its inode. */
  const openAs = async (ino: bigint) => {
    const fs = await import('node:fs/promises');
    const actual = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises');
    vi.mocked(fs.open).mockImplementationOnce(async (...args) => {
      const handle = await actual.open(...args);
      const stat = handle.stat.bind(handle);
      return Object.assign(handle, { stat: async (options?: { bigint?: boolean }) => asFile(await stat(options as { bigint: false }), ino) });
    });
  };

  // The observed pair, and a pair whose first inode prints as the number it rounds to, so the earlier number form of its identity is the same.
  it.each([[first, second], [132856189008924770n, 132856189008924773n]])('tells server.log from a file that replaced it with an inode equal only as a number, as NTFS file IDs above 2^53 are (%s, %s)', async (first, second) => {
    expect(Number(first)).toBe(Number(second));
    await writeFile(log(), OLD);
    await rm(join(switchboardFolder, SERVER_LOG_MARKER));
    vi.mocked(statSync).mockImplementationOnce(((path: string, options?: { bigint?: boolean }) => asFile(statSync(path, options as { bigint: false }), first)) as typeof statSync);
    markServerLog(switchboardFolder);
    await rename(log(), join(switchboardFolder, 'server.log.1'));
    await writeFile(log(), NEW);
    await openAs(second);
    expect(await readServerLog(switchboardFolder, 10)).toMatchObject({ text: NEW, more: false });
    // The file the marker names, moved back, keeps its earlier bytes withheld.
    await rm(log());
    await rename(join(switchboardFolder, 'server.log.1'), log());
    await openAs(first);
    expect(await readServerLog(switchboardFolder, 10)).toMatchObject({ text: '', more: false, earlierWithheld: true });
  });

  it('withholds the earlier bytes of the file a marker written with the inode as a number names', async () => {
    expect(BigInt(Number(first))).not.toBe(first);
    await writeFile(log(), OLD + NEW);
    // As earlier builds wrote it, from Stats, whose inode is a number.
    const stat = asFile(statSync(log()), first);
    await writeFile(join(switchboardFolder, SERVER_LOG_MARKER), JSON.stringify({ file: `${stat.ino}-${Math.round(stat.birthtimeMs)}`, cleanFrom: Buffer.byteLength(OLD) }));
    await openAs(first);
    expect(await readServerLog(switchboardFolder, 10)).toMatchObject({ text: NEW, more: false, earlierWithheld: true });
  });

  it('writes no marker when server.log cannot be read, so its lines stay withheld', async () => {
    await mkdir(log());
    await writeFile(join(switchboardFolder, SERVER_LOG_MARKER), JSON.stringify({ cleanSince: '2026-11-26T10:00:00.000Z' }));
    markServerLog(switchboardFolder);
    expect(JSON.parse(readFileSync(join(switchboardFolder, SERVER_LOG_MARKER), 'utf8'))).toEqual({ cleanSince: '2026-11-26T10:00:00.000Z' });
    expect((await readServerLog(switchboardFolder, 10)).withheld).toBe(SERVER_LOG_WITHHELD);
  });

  it('writes a marker from byte 0 of a server.log that does not exist yet', async () => {
    await rm(join(switchboardFolder, SERVER_LOG_MARKER));
    markServerLog(switchboardFolder);
    expect(marker()).toEqual({ file: '', cleanFrom: 0 });
    await writeFile(log(), NEW);
    expect((await readServerLog(switchboardFolder, 10)).text).toBe(NEW);
  });

  it('keeps the lines an earlier marker that held a start time showed, then cuts by position', async () => {
    await writeFile(log(), OLD + NEW);
    await writeFile(join(switchboardFolder, SERVER_LOG_MARKER), JSON.stringify({ cleanSince: '2026-11-26T10:00:00.000Z' }));
    // Until a server's start writes the marker again, the earlier form is not read.
    expect((await readServerLog(switchboardFolder, 10)).withheld).toBe(SERVER_LOG_WITHHELD);
    markServerLog(switchboardFolder);
    expect(marker().cleanFrom).toBe(Buffer.byteLength(OLD));
    expect(await readServerLog(switchboardFolder, 10)).toMatchObject({ text: NEW, more: false, earlierWithheld: true });
    // A line stamped before its time after the cut, written after the clock moved back, moves the cut past it.
    const back = '2026-11-25T00:00:00.000Z server: old build, clock moved back\n';
    await writeFile(log(), OLD + NEW + back + NEW);
    await writeFile(join(switchboardFolder, SERVER_LOG_MARKER), JSON.stringify({ cleanSince: '2026-11-26T10:00:00.000Z' }));
    markServerLog(switchboardFolder);
    expect(marker().cleanFrom).toBe(Buffer.byteLength(OLD + NEW + back));
    // With no line at or after its time, the cut is the end of the file.
    await writeFile(join(switchboardFolder, SERVER_LOG_MARKER), JSON.stringify({ cleanSince: '2026-12-01T00:00:00.000Z' }));
    markServerLog(switchboardFolder);
    expect(marker().cleanFrom).toBe(Buffer.byteLength(OLD + NEW + back + NEW));
  });

  it('gives no lines with a missing or broken marker, and a start writes it again from the end of server.log', async () => {
    await writeFile(log(), OLD + NEW);
    await writeFile(join(switchboardFolder, SERVER_LOG_MARKER), '{ broken');
    expect(await readServerLog(switchboardFolder, 10)).toEqual({ text: '', more: false, limited: false, missing: true, file: '', size: 0, withheld: SERVER_LOG_WITHHELD });
    await writeFile(join(switchboardFolder, SERVER_LOG_MARKER), JSON.stringify({ file: 'x', cleanFrom: -1 }));
    expect((await readServerLog(switchboardFolder, 10)).withheld).toBe(SERVER_LOG_WITHHELD);
    markServerLog(switchboardFolder);
    expect(marker().cleanFrom).toBe(Buffer.byteLength(OLD + NEW));
    expect(await readServerLog(switchboardFolder, 10)).toMatchObject({ text: '', more: false, earlierWithheld: true });
    await rm(join(switchboardFolder, SERVER_LOG_MARKER));
    expect((await readServerLog(switchboardFolder, 10)).withheld).toBe(SERVER_LOG_WITHHELD);
  });
});
