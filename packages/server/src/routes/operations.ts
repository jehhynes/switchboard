// Operations of the page's commands that create work (target-architecture.md § 4.4): a command repeated with its operation ID after a lost answer,
// a reconnect or a server restart answers its first result and creates nothing more.
import { createHash } from 'node:crypto';
import type { Store } from '@switchboard/core/db/store';

/** Why a command is refused whose operation ID its sign-in already used with other input. */
export const OPERATION_REUSED = 'This form was already sent with other details. Open it again to send these.';

export type Operations = Pick<Store['operations'], 'find' | 'save'>;

/** One command's operation: the sign-in that sent it, the command, its operation ID, and a hash of the input it is bound to. */
export interface OperationKey {
  actor: string;
  command: string;
  opId: string;
  input: string;
}

export function operationKey(actor: string, command: string, opId: string, input: unknown): OperationKey {
  return { actor, command, opId, input: createHash('sha256').update(JSON.stringify(input)).digest('hex') };
}

/** The answer to a repeat of `key`: the first result when its input is the same, 409 when not, or null when the command never created anything. */
export function repeated<T>(operations: Operations, key: OperationKey): { status: 200; body: T } | { status: 409; body: { error: string } } | null {
  const earlier = operations.find(key.actor, key.command, key.opId);

  if (earlier === null) {
    return null;
  }

  return earlier.input === key.input ? { status: 200, body: JSON.parse(earlier.result) as T } : { status: 409, body: { error: OPERATION_REUSED } };
}

/** Records what `key`'s command created, in the transaction that created it. */
export function record(operations: Operations, key: OperationKey, result: unknown, at: number): void {
  operations.save(key.actor, key.command, key.opId, { input: key.input, result: JSON.stringify(result) }, at);
}
