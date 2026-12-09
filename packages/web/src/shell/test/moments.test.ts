import { describe, expect, it } from 'vitest';
import { moment } from '../moments.js';

describe("the page's moments (moments.ts)", () => {
  it('runs each subscriber at each announcement in the order they subscribed, and no more once it unsubscribed', () => {
    const shown = moment<string>();
    const seen: string[] = [];
    const first = shown.subscribe((tab) => void seen.push(`first ${tab}`));

    shown.subscribe((tab) => void seen.push(`second ${tab}`));
    shown.announce('history');
    first();
    shown.announce('console');

    expect(seen).toEqual(['first history', 'second history', 'second console']);
  });

  it('runs a subscriber added during an announcement from the next one, and none removed during it', () => {
    const drawn = moment<number>();
    const seen: string[] = [];
    let late: (() => void) | null = null;

    drawn.subscribe((count) => {
      seen.push(`first ${count}`);
      late ??= drawn.subscribe((value) => void seen.push(`late ${value}`));
      dropRemoved();
    });
    const dropRemoved = drawn.subscribe((count) => void seen.push(`removed ${count}`));

    drawn.announce(1);
    drawn.announce(2);

    expect(seen).toEqual(['first 1', 'first 2', 'late 2']);
  });
});
