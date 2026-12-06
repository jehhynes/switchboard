import { mkdtemp, writeFile, appendFile, rename, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('node:fs/promises', async (original) => {
  const fs = await original<typeof import('node:fs/promises')>();
  return { ...fs, open: vi.fn(fs.open) };
});
// Imported again, so it opens files through the mock even when an earlier test file of a worker without isolation loaded it.
vi.resetModules();
const { readLog, readTail, SERVER_LOG_MAX_BYTES } = await import('../serverLog.js');
let switchboardFolder: string;
beforeEach(async () => { switchboardFolder = await mkdtemp(join(tmpdir(), 'parity-server-log-')); });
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

describe('the fixed logs', () => {
  it('reads holder.log', async () => {
    await writeFile(join(switchboardFolder, 'holder.log'), '2026-11-26T01:00:00.000Z info  Listening\n');
    expect((await readLog(switchboardFolder, 'holder', 10)).text).toBe('2026-11-26T01:00:00.000Z info  Listening\n');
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

  it('distinguishes two file IDs that round to the same number and share a birth time', async () => {
    const file = join(switchboardFolder, 'server.log');
    await writeFile(file, 'started\n');
    expect(Number(first)).toBe(Number(second));
    await openAs(first);
    const before = await readTail(file, 10);
    await openAs(second);
    expect((await readTail(file, 10)).file).not.toBe(before.file);
  });
});
