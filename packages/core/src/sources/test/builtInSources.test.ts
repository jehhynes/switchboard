import { describe, expect, it } from 'vitest';
import { adhocIdentity, BUILT_IN_SOURCES, builtInSource, folderKey, scheduleIdentity } from '../builtInSources.js';

// The stored names are a requirement: tickets, keys, workspace file names and `{{ticket.source}}` hold them (PRD R3, R82, R126).

describe('built-in sources (PRD R3, R6, R82)', () => {
  it('reserve the stored names adhoc and schedule', () => {
    expect(BUILT_IN_SOURCES).toEqual(['adhoc', 'schedule']);
    expect(adhocIdentity('3', 'D:/git/app')).toEqual({ source: 'adhoc', sourceKey: '3', repoRoot: 'D:/git/app' });
    expect(scheduleIdentity('nightly')).toEqual({ source: 'schedule', sourceKey: 'nightly' });
  });

  it("tell each built-in source's tickets from a configured source's", () => {
    expect([builtInSource('adhoc')?.name, builtInSource('schedule')?.name]).toEqual(['adhoc', 'schedule']);
    // A configured source whose name holds a built-in one is not it.
    expect([builtInSource('github'), builtInSource('adhoc-2'), builtInSource('schedules')]).toEqual([null, null, null]);
  });

  it("key an ad-hoc ticket by its folder's name, and no other ticket (PRD R27)", () => {
    expect(folderKey({ source: 'adhoc', sourceKey: '3', repoRoot: 'D:\\git\\app\\' })).toBe('app 3');
    expect(folderKey({ source: 'adhoc', sourceKey: '3', repoRoot: '' })).toBeNull();
    expect(folderKey({ source: 'adhoc', sourceKey: '3' })).toBeNull();
    expect(folderKey({ source: 'schedule', sourceKey: 'nightly', repoRoot: 'D:/git/app' })).toBeNull();
    // A ticket an earlier server's ticket report moved is its source's ticket now (PRD R83, withdrawn).
    expect(folderKey({ source: 'github', sourceKey: '77', repoRoot: 'D:/git/app' })).toBeNull();
  });
});
