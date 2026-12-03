export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A GitHub answer that lacks a field a read uses, or holds it malformed; the message names the read and the field. */
export class ResponseError extends Error {}

/** The entries of a GraphQL connection; throws naming `list` when it has none. */
export function nodesOf(connection: unknown, list: string): unknown[] {
  const nodes = isRecord(connection) ? connection.nodes : undefined;

  if (!Array.isArray(nodes)) {
    throw new ResponseError(`GitHub returned ${list} without their list.`);
  }

  return nodes;
}

/** Throws naming `entry` and `fields` for an entry of `connection` that is not an object or that `valid` rejects. */
export function checkNodes(connection: unknown, list: string, entry: string, fields: string, valid: (node: Record<string, unknown>) => boolean): void {
  for (const node of nodesOf(connection, list)) {
    if (!isRecord(node) || !valid(node)) {
      throw new ResponseError(`GitHub returned ${entry} without its ${fields}.`);
    }
  }
}

/** Whether `value` is absent or of `type`. */
export function absentOr(value: unknown, type: 'string' | 'boolean' | 'number'): boolean {
  return value === undefined || typeof value === type;
}

/** An author or actor: null for a deleted account, else its login and, where the query asks, its type. */
export function isActor(value: unknown): boolean {
  return value === null || (isRecord(value) && typeof value.login === 'string' && absentOr(value.__typename, 'string'));
}

/** A commit's checks: null when it has none, else a rollup with its state. */
export function isChecks(rollup: unknown): boolean {
  return rollup === null || (isRecord(rollup) && typeof rollup.state === 'string');
}
