import type { DatabaseSync, StatementSync } from 'node:sqlite';
import { text } from './columns.js';

/** How long an operation is kept, far longer than a page retries a command for. */
export const OPERATION_KEPT_MS = 7 * 86_400_000;

/** What a command a sign-in made with one operation ID did: the input it was bound to, as its caller encodes it, and its result as JSON. */
export interface Operation {
  input: string;
  result: string;
}

/**
 * Commands that created something, by sign-in, command and operation ID (architecture.md § Data model), so a command repeated after a lost
 * answer, a reconnect or a server restart creates nothing more. Written in the transaction that created it; see architecture.md § Standalone sessions, Repeated requests.
 */
export class OperationQueries {
  readonly #find: StatementSync;
  readonly #save: StatementSync;
  readonly #trim: StatementSync;

  constructor(db: DatabaseSync) {
    this.#find = db.prepare('SELECT input, result FROM operations WHERE actor = ? AND command = ? AND opId = ?');
    this.#save = db.prepare('INSERT INTO operations (actor, command, opId, input, result, at) VALUES (?, ?, ?, ?, ?, ?)');
    this.#trim = db.prepare('DELETE FROM operations WHERE at < ?');
  }

  /** The operation `actor`'s `command` with `opId` recorded, or null. */
  find(actor: string, command: string, opId: string): Operation | null {
    const row = this.#find.get(actor, command, opId);

    return row === undefined ? null : { input: text.read(row['input'], 'operations', 'input'), result: text.read(row['result'], 'operations', 'result') };
  }

  /** Records an operation at `at`, dropping those older than {@link OPERATION_KEPT_MS}; throws when one with its key exists. */
  save(actor: string, command: string, opId: string, operation: Operation, at: number): void {
    this.#trim.run(at - OPERATION_KEPT_MS);
    this.#save.run(actor, command, opId, operation.input, operation.result, at);
  }
}
