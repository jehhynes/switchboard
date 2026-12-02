import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { number, optionalNumber, optionalText, readRow, text } from './columns.js';
import type { Columns, StoredRow } from './columns.js';

/**
 * A handled assignment a session registered on a ticket (PRD R85): its key, when, the registering session, and its work item, which may since be
 * deleted, with that work item's playbook then. Registrations from before the work item was recorded have neither. The ticket's
 * `handledAssignmentKey` says which registration is current; any other has ended.
 */
export interface HandledAssignment {
  ticketId: number;
  key: string;
  at: number;
  sessionId: string;
  workItemId: number | null;
  playbook: string | null;
}

const HANDLED_ASSIGNMENT: Columns<HandledAssignment> = {
  ticketId: number,
  key: text,
  at: number,
  sessionId: text,
  workItemId: optionalNumber,
  playbook: optionalText,
};

const COLUMNS = 'ticketId, key, at, sessionId, workItemId, playbook';

function decode(row: StoredRow): HandledAssignment {
  return readRow('handledAssignments', HANDLED_ASSIGNMENT, row);
}

/** Handled-assignment registrations, in the `handledAssignments` table, written outside the activity log beside the event that logs them. */
export class HandledAssignmentQueries {
  readonly #register: StatementSync;
  readonly #registrations: StatementSync;
  readonly #registeredBy: StatementSync;
  readonly #ended: StatementSync;

  constructor(db: DatabaseSync) {
    this.#register = db.prepare(`INSERT INTO handledAssignments (${COLUMNS}) VALUES (:ticketId, :key, :at, :sessionId, :workItemId, :playbook)`);
    this.#registrations = db.prepare(`SELECT ${COLUMNS} FROM handledAssignments WHERE ticketId = ? ORDER BY id`);
    this.#registeredBy = db.prepare(`SELECT ${COLUMNS} FROM handledAssignments WHERE ticketId = ? AND sessionId = ? ORDER BY id DESC LIMIT 1`);
    this.#ended = db.prepare(`SELECT 1 FROM handledAssignments h JOIN tickets t ON t.id = h.ticketId
      WHERE h.ticketId = ? AND h.key = ? AND t.handledAssignmentKey IS NOT h.key`);
  }

  /** Records a registration; throws when the ticket already had one with this key. */
  register(assignment: HandledAssignment): void {
    this.#register.run({ ...assignment });
  }

  /** The ticket's registrations, oldest first. */
  registrations(ticketId: number): HandledAssignment[] {
    return this.#registrations.all(ticketId).map(decode);
  }

  /** The key of the session's latest registration on the ticket, or null. */
  registeredBy(ticketId: number, sessionId: string): string | null {
    const row = this.#registeredBy.get(ticketId, sessionId);

    return row === undefined ? null : decode(row).key;
  }

  /** Whether the ticket's assignment `key` was registered and has since ended. */
  ended(ticketId: number, key: string): boolean {
    return this.#ended.get(ticketId, key) !== undefined;
  }
}
