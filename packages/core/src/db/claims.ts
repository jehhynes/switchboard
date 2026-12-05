import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { number, readRow, text } from './columns.js';
import type { Columns, StoredRow } from './columns.js';

/** A claim keeps its reporting work item and playbook after that work item is deleted (PRD R85). */
export interface Claim {
  ticketId: number;
  key: string;
  at: number;
  sessionId: string;
  workItemId: number;
  playbook: string;
}

const CLAIM: Columns<Claim> = {
  ticketId: number,
  key: text,
  at: number,
  sessionId: text,
  workItemId: number,
  playbook: text,
};

const COLUMNS = 'ticketId, key, at, sessionId, workItemId, playbook';

function decode(row: StoredRow): Claim {
  return readRow('claims', CLAIM, row);
}

/** Assignment claims (architecture.md § Store). */
export class ClaimQueries {
  readonly #claim: StatementSync;
  readonly #forTicket: StatementSync;
  readonly #claimedBy: StatementSync;
  readonly #owner: StatementSync;
  readonly #released: StatementSync;

  constructor(db: DatabaseSync) {
    this.#claim = db.prepare(`INSERT INTO claims (${COLUMNS}) VALUES (:ticketId, :key, :at, :sessionId, :workItemId, :playbook)`);
    this.#forTicket = db.prepare(`SELECT ${COLUMNS} FROM claims WHERE ticketId = ? ORDER BY id`);
    this.#claimedBy = db.prepare(`SELECT key FROM claims WHERE ticketId = ? AND sessionId = ? ORDER BY id DESC LIMIT 1`);
    this.#owner = db.prepare('SELECT workItemId FROM claims WHERE ticketId = ? AND key = ?');
    this.#released = db.prepare(`SELECT 1 FROM claims h JOIN tickets t ON t.id = h.ticketId
      WHERE h.ticketId = ? AND h.key = ? AND t.claimKey IS NOT h.key`);
  }

  /** Records a claim; throws when the ticket already had one with this key. */
  claim(assignment: Claim): void {
    this.#claim.run({ ...assignment });
  }

  /** The ticket's claims, oldest first. */
  forTicket(ticketId: number): Claim[] {
    return this.#forTicket.all(ticketId).map(decode);
  }

  /** The key of the session's latest claim on the ticket, or null. */
  claimedBy(ticketId: number, sessionId: string): string | null {
    const row = this.#claimedBy.get(ticketId, sessionId);

    return row === undefined ? null : text.read(row['key'], 'claims', 'key');
  }

  owner(ticketId: number, key: string): number | null {
    const row = this.#owner.get(ticketId, key);
    return row === undefined ? null : number.read(row['workItemId'], 'claims', 'workItemId');
  }

  /** Whether the ticket's assignment `key` was claimed and has since been released. */
  released(ticketId: number, key: string): boolean {
    return this.#released.get(ticketId, key) !== undefined;
  }
}
