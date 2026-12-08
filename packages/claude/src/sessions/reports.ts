import type { Restored } from '@switchboard/domain/contract/provider';
import type { Session } from '@switchboard/domain/model';
import { isHeld } from './record.js';

/** The variable Claude Code sets in its sessions' shells to the ID of the copy that runs (mechanics M63). */
export const SESSION_VARIABLE = 'CLAUDE_CODE_SESSION_ID';

/** What Claude's report authorization and its session-start hook's instructions read. */
export interface ClaudeReportPorts {
  /** Reads every session's state again, which follows a held process's new ID (PRD R93). */
  readRoster(): Promise<void>;
  /** The session's report contract and its conversation rules. */
  contract(session: Session): string;
  rules(session: Session): string;
}

/** Reports and the session-start hook's instructions of held Claude sessions, told apart by the copy that runs (PRD R93). */
export class ClaudeReports {
  constructor(private readonly ports: ClaudeReportPorts) {}

  /**
   * Why a report from the copy `environment` names is refused: a held session follows only its own held process's ID changes, which a roster read
   * adopts, so a report from another copy starts one and is refused (PRD R93).
   */
  authorize(session: Session, environment: Readonly<Record<string, string>>): string | null {
    const copy = environment[SESSION_VARIABLE];

    if (!copy || session.nativeSessionId === null || session.nativeSessionId === copy) {
      return null;
    }

    void this.ports.readRoster();

    return `Session ${copy.slice(0, 8)} is not the session Switchboard started, so the report was not recorded.`;
  }

  /** The report contract and the conversation rules after a compaction, and the rules alone after a resume, which keeps the prompt the session started with. */
  restore(session: Session, source: 'compact' | 'resume'): Restored | null {
    if (!isHeld(session)) {
      return null;
    }

    return { session, text: source === 'resume' ? this.ports.rules(session) : `${this.ports.contract(session)}\n\n${this.ports.rules(session)}` };
  }
}
