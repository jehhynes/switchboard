import type { FoundSession, Registration, Restored, Session, SessionQueries, SessionRunner } from '@switchboard/core';

/** The variable Claude Code sets in its sessions' shells to the ID of the copy that runs (mechanics M63). */
export const SESSION_VARIABLE = 'CLAUDE_CODE_SESSION_ID';

/** What Claude's report authorization, its session-start hook's instructions and its registration read. */
export interface ClaudeReportPorts {
  sessions: Pick<SessionQueries, 'sessionByNativeId' | 'startedSessions' | 'activeSessions'>;
  /** The runner of sessions it does not hold, which relates copies by their transcripts and reads the roster (PRD R78, R81). */
  background: Pick<SessionRunner, 'relation' | 'forkOf' | 'live'>;
  /** The runner of held sessions, which follows a held process's new ID (PRD R93). */
  held: Pick<SessionRunner, 'heldBy'>;
  readRoster(): Promise<void>;
  workItemKey(workItemId: number): string | null;
  /** The session's report contract and its conversation rules. */
  contract(session: Session): string;
  rules(session: Session): string;
}

/** Reports, the session-start hook's instructions and registration of Claude sessions, told apart by the copy that runs (PRD R78, R81). */
export class ClaudeReports {
  constructor(private readonly ports: ClaudeReportPorts) {}

  private relation(nativeSessionId: string, session: Session) {
    return this.ports.background.relation?.(nativeSessionId, session) ?? 'unrelated';
  }

  /**
   * Why a report from the copy `environment` names is refused: the copy is one a fork retired (PRD R78). A report from a newer fork not adopted
   * yet is taken and starts a roster read; one from an unrelated copy is taken as before.
   */
  authorize(session: Session, environment: Readonly<Record<string, string>>): string | null {
    const copy = environment[SESSION_VARIABLE];

    if (!copy || session.nativeSessionId === null || session.nativeSessionId === copy) {
      return null;
    }

    // A Code Mode session follows only its own held process's ID changes, which a roster read adopts (PRD R93).
    if (session.codeMode === true) {
      void this.ports.readRoster();

      return `Session ${copy.slice(0, 8)} is not the session Switchboard started, so the report was not recorded.`;
    }

    const relation = this.relation(copy, session);

    if (relation === 'newer') {
      void this.ports.readRoster();
    }

    return relation === 'older' ? `Session ${copy.slice(0, 8)} was replaced by fork ${session.shortId ?? session.nativeSessionId.slice(0, 8)}, so the report was not recorded.` : null;
  }

  /**
   * The report contract after a compaction, for the session or a newer fork of it not adopted yet (PRD R78); after a resume, which keeps the prompt
   * the session started with, only a Code Mode session gets the current conversation rules.
   */
  restore(session: Session | null, nativeSessionId: string, source: 'compact' | 'resume'): Restored | null {
    const found = session ?? (this.ports.background.forkOf?.(nativeSessionId, this.ports.sessions.startedSessions().filter((one) => one.codeMode !== true)) ?? null);

    if (found === null || (source === 'resume' && found.codeMode !== true)) {
      return null;
    }

    if (source === 'resume') {
      return { session: found, text: this.ports.rules(found) };
    }

    const contract = this.ports.contract(found);

    return { session: found, text: found.codeMode === true ? `${contract}\n\n${this.ports.rules(found)}` : contract };
  }

  /**
   * Registers with `add` the live Claude session the operator started outside Switchboard that ran the register command, as a work item (PRD R81),
   * right after the checks below, in the same turn; answers the session Switchboard has for it again, as for a retry after a lost reply. A copy of a Switchboard session's family, newer or older, is refused,
   * because a fork continues that session (PRD R78).
   */
  async register(environment: Readonly<Record<string, string>>, add: (live: FoundSession) => string | null): Promise<Registration | null> {
    const nativeSessionId = environment[SESSION_VARIABLE];

    if (!nativeSessionId) {
      return null;
    }

    const known = this.ports.sessions.sessionByNativeId(nativeSessionId);

    if (known !== null) {
      return { session: known, already: true };
    }

    const live = this.ports.background.live === undefined ? { error: 'The Claude runner cannot register sessions.' } : await this.ports.background.live(nativeSessionId);
    // The store is read again after the roster read, because another request can register this session or a related one meanwhile, as a retry
    // after a lost reply does.
    const registered = this.ports.sessions.sessionByNativeId(nativeSessionId);

    if (registered !== null) {
      return { session: registered, already: true };
    }

    const family = this.ports.sessions.startedSessions().find((session) => session.provider === 'claude' && (session.retiredIds.includes(nativeSessionId) || (session.codeMode !== true && this.relation(nativeSessionId, session) !== 'unrelated')));

    if (family !== undefined) {
      return { refused: `This session is a copy of ${this.ports.workItemKey(family.workItemId)}, which Switchboard continues in its latest copy.` };
    }

    // After /clear, /branch or /resume in a held session's terminal its new ID is followed there, not registered (PRD R81, R93).
    const held = this.ports.held.heldBy?.(nativeSessionId, this.ports.sessions.activeSessions()) ?? null;

    if (held !== null) {
      return { refused: `This session already belongs to work item ${this.ports.workItemKey(held.workItemId)}.` };
    }

    if (live === null) {
      return { refused: `Claude does not list session ${nativeSessionId} as running.` };
    }

    if ('error' in live) {
      return { refused: live.error };
    }

    const refused = add({ nativeSessionId, shortId: live.shortId, cwd: live.cwd });

    return refused === null ? { session: this.ports.sessions.sessionByNativeId(nativeSessionId)!, already: false } : { refused };
  }
}
