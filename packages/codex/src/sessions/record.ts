import type { ProviderRecord, Session } from '@switchboard/domain/model';

/** The developer instructions delivered to a thread: their hash, and the native compaction they were delivered after, if any. */
export interface DeliveredInstructions {
  hash: string;
  compactionId: string | null;
}

/** Codex's record of a session it runs as a thread of the server's app-server (PRD R107): the instructions last delivered to it, if any. */
export interface ThreadRecord {
  instructions: DeliveredInstructions | null;
}

const VERSION = 1;

/** The record a thread is stored with. */
export function threadRecord(instructions: DeliveredInstructions | null): ProviderRecord {
  return { version: VERSION, data: { instructions } satisfies ThreadRecord };
}

/** The session's thread record; null for another provider's session, one not run as a thread, as an earlier server's `codex exec` one, or a record of another version. */
export function threadOf(session: Pick<Session, 'provider' | 'providerRecord'>): ThreadRecord | null {
  const record = session.provider === 'codex' ? session.providerRecord : null;
  const data = (record?.version === VERSION ? record.data : null) as Partial<ThreadRecord> | null;

  if (typeof data !== 'object' || data === null) {
    return null;
  }

  const instructions = data.instructions;

  if (instructions === null) {
    return { instructions: null };
  }

  return typeof instructions === 'object' && typeof instructions.hash === 'string' && (instructions.compactionId === null || typeof instructions.compactionId === 'string')
    ? { instructions: { hash: instructions.hash, compactionId: instructions.compactionId } }
    : null;
}
