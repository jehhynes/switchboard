import { describe, expect, it } from 'vitest';
import { closeEach } from '../shutdown.js';

describe('closeEach', () => {
  it('runs every close in order, past one that throws or rejects, and hands on each failure', async () => {
    const ran: string[] = [];
    const failures: unknown[] = [];

    await closeEach(
      [
        () => void ran.push('a'),
        () => {
          ran.push('b');
          throw new Error('b failed');
        },
        async () => {
          ran.push('c');
          throw new Error('c failed');
        },
        () => void ran.push('d'),
      ],
      (error) => failures.push((error as Error).message),
    );

    expect(ran).toEqual(['a', 'b', 'c', 'd']);
    expect(failures).toEqual(['b failed', 'c failed']);
  });
});
