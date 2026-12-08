import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite';

/** How a table's column reads into its model field and writes back. */
export interface Column<T> {
  /** The field a stored value holds; throws naming the table and column when it holds none. */
  read(value: unknown, table: string, column: string): T;
  write(value: T): SQLInputValue;
}

/** A table's columns, one for each field of its model type, in the table's column order. */
export type Columns<T> = { readonly [K in keyof T]-?: Column<Exclude<T[K], undefined>> };

/** A stored row as SQLite returns it. */
export type StoredRow = Record<string, unknown>;

/** Throws naming the table and column, and the stored text when there is one. */
function refuse(table: string, column: string, what: string, stored?: string): never {
  throw new Error(`${/^[aeiou]/i.test(table) ? 'An' : 'A'} ${table} row's ${column}${stored === undefined ? '' : ` ${JSON.stringify(stored)}`} is not ${what}.`);
}

/** A text column whose values the type names; the values are not checked against it, so it suits only a type whose stored values outgrew it. */
export function textAs<T extends string>(): Column<T> {
  return {
    read: (value, table, column) => (typeof value === 'string' ? (value as T) : refuse(table, column, 'text')),
    write: (value) => value,
  };
}

export const text: Column<string> = textAs<string>();

/** A text column of a closed type, whose every value `values` names, so the compiler finds one left out; any other stored value fails the read. */
export function oneOf<T extends string>(values: { readonly [K in T]: true }): Column<T> {
  const allowed: readonly string[] = Object.keys(values);

  return {
    read: (value, table, column) => {
      const stored = text.read(value, table, column);

      return allowed.includes(stored) ? (stored as T) : refuse(table, column, `one of ${allowed.join(', ')}`, stored);
    },
    write: (value) => value,
  };
}

/** A number column; a time the schema stores as a real number reads as stored. */
export const number: Column<number> = {
  read: (value, table, column) => (typeof value === 'number' ? value : refuse(table, column, 'a number')),
  write: (value) => value,
};

/** A boolean stored as 0 or 1. */
export const flag: Column<boolean> = {
  read: (value, table, column) => (value === 1 ? true : value === 0 ? false : refuse(table, column, '0 or 1')),
  write: (value) => (value ? 1 : 0),
};

/** A value stored as JSON text, which `check` accepts; `what` names it in a refusal. */
export function json<T>(check: (value: unknown) => value is T, what: string): Column<T> {
  return {
    read: (value, table, column) => {
      let parsed: unknown;

      try {
        parsed = typeof value === 'string' ? JSON.parse(value) : undefined;
      } catch {
        parsed = undefined;
      }

      return check(parsed) ? parsed : refuse(table, column, what);
    },
    write: (value) => JSON.stringify(value),
  };
}

/** The column, or null. */
export function optional<T>(column: Column<T>): Column<T | null> {
  return {
    read: (value, table, name) => (value === null ? null : column.read(value, table, name)),
    write: (value) => (value === null ? null : column.write(value)),
  };
}

export const optionalText = optional(text);
export const optionalNumber = optional(number);

/** Reads a stored row as its model type; throws naming the first column that holds no field. */
export function readRow<T>(table: string, columns: Columns<T>, row: StoredRow): T {
  const result: Record<string, unknown> = {};

  for (const [name, column] of Object.entries(columns) as Array<[string, Column<unknown>]>) {
    result[name] = column.read(row[name], table, name);
  }

  return result as T;
}

/** The stored values of some fields, for an insert or update; throws on a field the table has no column for. */
export function writeRow<T>(table: string, columns: Columns<T>, values: Partial<T>): Record<string, SQLInputValue> {
  const result: Record<string, SQLInputValue> = {};

  for (const [name, value] of Object.entries(values)) {
    const column = (columns as Record<string, Column<unknown> | undefined>)[name];

    if (column === undefined) {
      throw new Error(`The ${table} table has no column ${name}.`);
    }

    // SQLite refuses to bind undefined, so a field given as undefined fails the write.
    result[name] = value === undefined ? (undefined as unknown as SQLInputValue) : column.write(value);
  }

  return result;
}

/** A connection's statements, each prepared on first use: the inserts and updates, whose columns vary with the fields given, and any other. */
export class Statements {
  readonly #db: DatabaseSync;
  readonly #prepared = new Map<string, StatementSync>();

  constructor(db: DatabaseSync) {
    this.#db = db;
  }

  prepared(sql: string): StatementSync {
    let statement = this.#prepared.get(sql);

    if (statement === undefined) {
      statement = this.#db.prepare(sql);
      this.#prepared.set(sql, statement);
    }

    return statement;
  }

  /** The rows of `table` whose `column` holds one of `ids`, by `order`, read at once for many work items or tickets. */
  among(table: string, column: string, ids: readonly (number | string)[], order: string): StoredRow[] {
    return ids.length === 0 ? [] : (this.prepared(`SELECT * FROM ${table} WHERE ${column} IN (SELECT value FROM json_each(?)) ORDER BY ${order}`).all(JSON.stringify(ids)) as StoredRow[]);
  }

  /** Inserts a row of the stored values, from `writeRow`; its rowid. */
  insert(table: string, params: Record<string, SQLInputValue>): number {
    const keys = Object.keys(params);

    return Number(this.prepared(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map((key) => `:${key}`).join(', ')})`).run(params).lastInsertRowid);
  }

  /** Sets the stored values, from `writeRow`, of the row whose `id` is `id`; how many rows it changed. `params` holds at least one value. */
  update(table: string, params: Record<string, SQLInputValue>, id: SQLInputValue): number {
    const keys = Object.keys(params);

    return Number(this.prepared(`UPDATE ${table} SET ${keys.map((key) => `${key} = :${key}`).join(', ')} WHERE id = :id`).run({ ...params, id }).changes);
  }
}
