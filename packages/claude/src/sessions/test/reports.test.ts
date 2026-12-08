import { describe, expect, it } from 'vitest';
import type { Session } from '@switchboard/domain/model';
import { ClaudeReports } from '../reports.js';
import { heldRecord } from '../record.js';

function session(patch: Partial<Session> = {}): Session {
  return {
    id: 's1', workItemId: 1, kind: 'task', provider: 'claude', nativeSessionId: 'native-1', shortId: 'native-1', cwd: 'D:/git/widgets', state: 'running', stateAt: 0,
    stateDetail: null, outcome: null, outcomeDetail: null, startedAt: 0, endedAt: null, released: false, releasing: false, question: null, reports: [],
    retiredIds: [], providerRecord: heldRecord(true), launchId: 'launch-1', ...patch,
  };
}

/** Claude's reports, counting the roster reads they ask for. */
function reports() {
  const rosterReads: number[] = [];
  const claude = new ClaudeReports({
    readRoster: async () => void rosterReads.push(1),
    contract: (one) => `contract of ${one.id}`,
    rules: (one) => `rules of ${one.id}`,
  });

  return { claude, rosterReads };
}

const copy = (nativeSessionId: string) => ({ CLAUDE_CODE_SESSION_ID: nativeSessionId });

describe("a Claude session's reports (PRD R93)", () => {
  it('takes a report from the session itself or a caller naming no copy, without a roster read', () => {
    const { claude, rosterReads } = reports();

    expect(claude.authorize(session(), copy('native-1'))).toBeNull();
    expect(claude.authorize(session(), {})).toBeNull();
    expect(claude.authorize(session(), copy(''))).toBeNull();
    expect(claude.authorize(session({ nativeSessionId: null }), copy('other'))).toBeNull();
    expect(rosterReads).toHaveLength(0);
  });

  it('refuses any other copy and reads the roster, which adopts a held process\'s own ID changes', () => {
    const { claude, rosterReads } = reports();

    expect(claude.authorize(session(), copy('cleared-uuid'))).toBe('Session cleared- is not the session Switchboard started, so the report was not recorded.');
    expect(rosterReads).toHaveLength(1);
  });
});

describe("a Claude session's session-start hook (PRD R23)", () => {
  it('gives a held session the contract and the conversation rules after a compaction, and the rules alone after a resume', () => {
    const { claude } = reports();
    const held = session();

    expect(claude.restore(held, 'compact')).toEqual({ session: held, text: 'contract of s1\n\nrules of s1' });
    expect(claude.restore(held, 'resume')).toEqual({ session: held, text: 'rules of s1' });
  });

  it('gives nothing to a session Switchboard did not hold', () => {
    const { claude } = reports();

    expect(claude.restore(session({ providerRecord: null }), 'compact')).toBeNull();
    expect(claude.restore(session({ providerRecord: null }), 'resume')).toBeNull();
  });
});
