import type { ProviderRecord, Session } from '@switchboard/domain/model';

/** Claude's record of a session it holds in the terminal holder (PRD R93): whether it runs in Code Mode, as `sessions.codeMode` said at its start; its resumes keep it. */
export interface HeldRecord {
  codeMode: boolean;
}

const VERSION = 1;

/** The record a held session is stored with. */
export function heldRecord(codeMode: boolean): ProviderRecord {
  return { version: VERSION, data: { codeMode } satisfies HeldRecord };
}

/** The session's held record; null for another provider's session, one Switchboard did not hold, as an earlier server's, or a record of another version. */
export function heldOf(session: Pick<Session, 'provider' | 'providerRecord'>): HeldRecord | null {
  const record = session.provider === 'claude' ? session.providerRecord : null;
  const data = record?.version === VERSION ? record.data : null;

  return typeof data === 'object' && data !== null && typeof (data as Partial<HeldRecord>).codeMode === 'boolean' ? { codeMode: (data as HeldRecord).codeMode } : null;
}

/** Whether Switchboard holds the session in the terminal holder (PRD R93, R95). */
export function isHeld(session: Pick<Session, 'provider' | 'providerRecord'>): boolean {
  return heldOf(session) !== null;
}
