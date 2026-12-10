import { describe, expect, it } from 'vitest';
import { needsText } from '../alerts.js';

describe('needsText (alerts.ts)', () => {
  it('strips a single leading Volant Code prefix and leaves other text intact', () => {
    expect(needsText('Volant Code: Side — Review, then approve')).toBe('Side — Review, then approve');
    expect(needsText('Side — Review, then approve')).toBe('Side — Review, then approve');
    expect(needsText('Volant Code: Volant Code: Title — Blocked')).toBe('Volant Code: Title — Blocked');
  });
});
