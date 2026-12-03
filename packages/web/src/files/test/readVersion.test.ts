import { describe, expect, it, vi } from 'vitest';
import { nextReadVersion } from '../readVersion.js';

describe('nextReadVersion', () => {
  it('gives distinct versions to two reads in one millisecond', () => {
    vi.spyOn(Date, 'now').mockReturnValue(1_000);

    const first = nextReadVersion();
    const second = nextReadVersion();

    expect(first).not.toBe(second);
    // Never a file view's ETag, which the server quotes.
    expect(first).toMatch(/^read \d+$/);
    vi.restoreAllMocks();
  });
});
