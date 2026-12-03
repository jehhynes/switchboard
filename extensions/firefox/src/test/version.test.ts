import { describe, expect, it } from 'vitest';
import { buildNumber, signingRefusal } from '../version.mjs';

describe('buildNumber', () => {
  it('counts whole minutes since 2026-01-01 UTC, so a build in a later minute has a higher version', () => {
    expect(buildNumber(Date.UTC(2026, 0, 1))).toBe(0);
    expect(buildNumber(Date.UTC(2026, 0, 1, 0, 1, 59))).toBe(1);
    expect(buildNumber(Date.UTC(2026, 10, 3, 12, 0))).toBe(441_360);
  });

});

describe('signingRefusal', () => {
  it('refuses a version already signed, as from a build in the same minute, or lower than a signed one', () => {
    expect(signingRefusal('0.0.1.441360', [])).toBeNull();
    expect(signingRefusal('0.0.1.441360', ['0.0.1.441359', '0.0.1.9'])).toBeNull();
    expect(signingRefusal('0.0.2.5', ['0.0.1.441360'])).toBeNull();
    expect(signingRefusal('0.0.1.441360', ['0.0.1.441359', '0.0.1.441360'])).toBe('Version 0.0.1.441360 is already signed. Builds in the same minute get the same version: wait a minute and sign again.');
    expect(signingRefusal('0.0.1.441360', ['0.0.1.441361'])).toBe('Version 0.0.1.441360 is lower than the signed version 0.0.1.441361. Check the clock.');
    expect(signingRefusal('0.0.1.9', ['0.0.1.10'])).toBe('Version 0.0.1.9 is lower than the signed version 0.0.1.10. Check the clock.');
    expect(signingRefusal('0.0.2', ['0.0.1.441360'])).toBeNull();
  });
});
