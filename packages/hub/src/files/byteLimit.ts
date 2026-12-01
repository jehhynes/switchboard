import type { FileHandle } from 'node:fs/promises';

/**
 * At most `cap` bytes of an open file from its start: `large` when it holds more, so a file that grows while it is read is still cut at the
 * cap; null when it cannot be read.
 */
export async function readLimited(handle: FileHandle, cap: number): Promise<Buffer | 'large' | null> {
  try {
    const buffer = Buffer.alloc(cap + 1);
    let length = 0;

    for (;;) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);

      length += bytesRead;

      if (bytesRead === 0 || length > cap) {
        break;
      }
    }

    return length > cap ? 'large' : buffer.subarray(0, length);
  } catch {
    return null;
  }
}
