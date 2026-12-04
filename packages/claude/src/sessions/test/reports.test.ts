import { describe, expect, it } from 'vitest';
import type { CopyRelation, Session } from '@switchboard/core';
import { ClaudeReports } from '../reports.js';

function session(patch: Partial<Session> = {}): Session {
  return {
    id: 's1', workItemId: 1, kind: 'task', provider: 'claude', nativeSessionId: 'native-1', shortId: 'native-1', cwd: 'D:/git/widgets', state: 'running', stateAt: 0,
    stateDetail: null, outcome: null, outcomeDetail: null, startedAt: 0, endedAt: null, released: true, releasing: false, question: null, reports: [],
    retiredIds: [], external: true, codeMode: false, launchId: null, ...patch,
  };
}

/** Claude's reports over the given sessions, whose copies relate to them by `relation`, with the roster's answer for a live copy `live`. */
function reports(sessions: Session[], options: { relation?: (copy: string, session: Session) => CopyRelation; forkOf?: Session | null; live?: { shortId: string; cwd: string } | null | { error: string }; heldBy?: Session | null } = {}) {
  const rosterReads: number[] = [];
  const claude = new ClaudeReports({
    sessions: {
      sessionByNativeId: (id) => sessions.find((one) => one.nativeSessionId === id) ?? null,
      startedSessions: () => sessions,
      activeSessions: () => sessions.filter((one) => one.state !== 'ended'),
    },
    background: { relation: options.relation ?? (() => 'unrelated'), forkOf: () => options.forkOf ?? null, live: async () => options.live ?? null },
    held: { heldBy: () => options.heldBy ?? null },
    readRoster: async () => void rosterReads.push(1),
    workItemKey: (id) => `adhoc ${id}`,
    contract: (one) => `contract of ${one.id}`,
    rules: (one) => `rules of ${one.id}`,
  });

  return { claude, rosterReads };
}

const copy = (nativeSessionId: string) => ({ CLAUDE_CODE_SESSION_ID: nativeSessionId });
/** Adds nothing: these registrations are refused or find no session. */
const none = () => 'Nothing is added.';

describe("a Claude session's reports (PRD R78)", () => {
  it('refuses a copy a fork retired, takes a newer fork and reads the roster, and takes an unrelated copy, the session itself or a caller naming no copy', () => {
    const relation: Record<string, CopyRelation> = { 'old-copy': 'older', 'new-copy': 'newer', other: 'unrelated' };
    const { claude, rosterReads } = reports([], { relation: (one) => relation[one] ?? 'older' });

    expect(claude.authorize(session(), copy('old-copy'))).toBe('Session old-copy was replaced by fork native-1, so the report was not recorded.');
    expect(rosterReads).toHaveLength(0);
    expect(claude.authorize(session(), copy('new-copy'))).toBeNull();
    expect(rosterReads).toHaveLength(1);
    expect(claude.authorize(session(), copy('other'))).toBeNull();
    expect(claude.authorize(session(), copy('native-1'))).toBeNull();
    expect(claude.authorize(session(), {})).toBeNull();
    expect(claude.authorize(session(), copy(''))).toBeNull();
    expect(claude.authorize(session({ nativeSessionId: null }), copy('old-copy'))).toBeNull();
  });

  it('refuses any other copy of a Code Mode session and reads the roster, which adopts its own ID changes (PRD R93)', () => {
    const { claude, rosterReads } = reports([], { relation: () => 'newer' });

    expect(claude.authorize(session({ codeMode: true }), copy('cleared-uuid'))).toBe('Session cleared- is not the session Switchboard started, so the report was not recorded.');
    expect(rosterReads).toHaveLength(1);
  });
});

describe("a Claude session's session-start hook (PRD R23)", () => {
  it('gives the contract after a compaction, with the conversation rules in Code Mode, and only a Code Mode session the rules after a resume', () => {
    const { claude } = reports([]);
    const held = session({ codeMode: true });

    expect(claude.restore(session(), 'native-1', 'compact')).toEqual({ session: session(), text: 'contract of s1' });
    expect(claude.restore(held, 'native-1', 'compact')).toEqual({ session: held, text: 'contract of s1\n\nrules of s1' });
    expect(claude.restore(held, 'native-1', 'resume')).toEqual({ session: held, text: 'rules of s1' });
    expect(claude.restore(session(), 'native-1', 'resume')).toBeNull();
  });

  it('gives a newer fork not adopted yet the contract of the session it continues, and nothing to a copy of none', () => {
    const forked = session({ id: 's2' });

    expect(reports([forked], { forkOf: forked }).claude.restore(null, 'fork-1', 'compact')).toEqual({ session: forked, text: 'contract of s2' });
    expect(reports([forked]).claude.restore(null, 'fork-1', 'compact')).toBeNull();
  });
});

describe('registering a Claude session (PRD R81)', () => {
  const live = { shortId: '9273f594', cwd: 'D:/git/widgets' };

  it('registers the live copy the variables name, and answers the session Switchboard has for it again', async () => {
    const sessions: Session[] = [];
    const added = session({ nativeSessionId: 'mine' });
    const add = (found: { nativeSessionId: string; shortId: string; cwd: string }) => (sessions.push({ ...added, ...found }), null);
    const { claude } = reports(sessions, { live });

    expect(await claude.register(copy('mine'), add)).toEqual({ session: { ...added, nativeSessionId: 'mine', ...live }, already: false });
    expect(sessions).toHaveLength(1);
    expect(await claude.register(copy('mine'), add)).toEqual({ session: sessions[0], already: true });
    expect(sessions).toHaveLength(1);
  });

  it("answers the refusal of the session's addition", async () => {
    expect(await reports([], { live }).claude.register(copy('mine'), () => 'The title is empty.')).toEqual({ refused: 'The title is empty.' });
  });

  it('finds no session of its own in variables naming no Claude copy', async () => {
    expect(await reports([], { live }).claude.register({}, none)).toBeNull();
    expect(await reports([], { live }).claude.register(copy(''), none)).toBeNull();
  });

  it("refuses a copy of a Switchboard session's family, a held session's new ID, an unlisted copy and a failed roster read", async () => {
    const family = session({ nativeSessionId: 'current', retiredIds: ['retired'] });
    const held = session({ id: 's2', workItemId: 2, codeMode: true });

    expect(await reports([family], { live }).claude.register(copy('retired'), none)).toEqual({ refused: 'This session is a copy of adhoc 1, which Switchboard continues in its latest copy.' });
    expect(await reports([family], { live, relation: () => 'newer' }).claude.register(copy('fork'), none)).toEqual({ refused: 'This session is a copy of adhoc 1, which Switchboard continues in its latest copy.' });
    expect(await reports([], { live, heldBy: held }).claude.register(copy('cleared'), none)).toEqual({ refused: 'This session already belongs to work item adhoc 2.' });
    expect(await reports([]).claude.register(copy('gone'), none)).toEqual({ refused: 'Claude does not list session gone as running.' });
    expect(await reports([], { live: { error: 'claude agents timed out' } }).claude.register(copy('mine'), none)).toEqual({ refused: 'claude agents timed out' });
  });
});
