/** A value, or why there is none. */
export type Result<T> = { value: T } | { error: string };

/** Parses untrusted data into a `T`. */
export interface Schema<T> {
  parse(value: unknown): Result<T>;
}

const is = <T>(expected: string, test: (value: unknown) => value is T): Schema<T> => ({ parse: (value) => (test(value) ? { value } : { error: `Expected ${expected}.` }) });

export const stringSchema: Schema<string> = is('text', (value): value is string => typeof value === 'string');
export const numberSchema: Schema<number> = is('a number', (value): value is number => typeof value === 'number' && Number.isFinite(value));
export const booleanSchema: Schema<boolean> = is('true or false', (value): value is boolean => typeof value === 'boolean');
export const integerSchema: Schema<number> = is('a whole number', (value): value is number => Number.isInteger(value));
export const trueSchema: Schema<true> = is('true', (value): value is true => value === true);
/** The page's operation ID, which the server answers once. */
export const opIdSchema: Schema<string> = { parse: (value) => (typeof value === 'string' && value !== '' && value.length <= 200 ? { value } : { error: 'Expected an operation ID.' }) };

/** Text of at most `max` characters. */
export const textUpTo = (max: number): Schema<string> => ({ parse: (value) => (typeof value === 'string' && value.length <= max ? { value } : { error: `Expected text of at most ${max} characters.` }) });

/** `schema`, refusing with `expected` in place of its own reason. */
export function expecting<T>(expected: string, schema: Schema<T>): Schema<T> {
  return {
    parse: (value) => {
      const parsed = schema.parse(value);

      return 'error' in parsed ? { error: expected } : parsed;
    },
  };
}

/** One of `values`. */
export function oneOf<T extends string>(...values: T[]): Schema<T> {
  return is(values.join(' or '), (value): value is T => (values as unknown[]).includes(value));
}

export function nullOr<T>(schema: Schema<T>): Schema<T | null> {
  return { parse: (value) => (value === null ? { value: null } : schema.parse(value)) };
}

/** A field that may be left out. */
export function absentOr<T>(schema: Schema<T>): Schema<T | undefined> {
  return { parse: (value) => (value === undefined ? { value: undefined } : schema.parse(value)) };
}

export function arrayOf<T>(schema: Schema<T>): Schema<T[]> {
  return {
    parse: (value) => {
      if (!Array.isArray(value)) {
        return { error: 'Expected a list.' };
      }

      const parsed: T[] = [];

      for (const [index, entry] of value.entries()) {
        const one = schema.parse(entry);

        if ('error' in one) {
          return { error: `[${index}] ${one.error}` };
        }

        parsed.push(one.value);
      }

      return { value: parsed };
    },
  };
}

/** Whether `value` is a plain object, not null or a list. */
export const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Parses each named field of an object, stopping at the first that fails; the error names the field. */
function fieldsOf(value: Record<string, unknown>, fields: Record<string, Schema<unknown> | undefined>): Result<Record<string, unknown>> {
  const parsed: Record<string, unknown> = {};

  for (const [key, schema] of Object.entries(fields)) {
    const one = schema?.parse(value[key]);

    if (one === undefined) {
      continue;
    }

    if ('error' in one) {
      return { error: `${key}: ${one.error}` };
    }

    if (one.value !== undefined) {
      parsed[key] = one.value;
    }
  }

  return { value: parsed };
}

/** An object whose every value `schema` parses. */
export const recordOf = <T>(schema: Schema<T>): Schema<Record<string, T>> => ({
  parse: (value) => {
    if (!isObject(value)) {
      return { error: 'Expected an object.' };
    }

    const parsed: Record<string, T> = {};

    for (const [key, entry] of Object.entries(value)) {
      const one = schema.parse(entry);

      if ('error' in one) {
        return { error: `${key}: ${one.error}` };
      }

      parsed[key] = one.value;
    }

    return { value: parsed };
  },
});

/** An object with every field of `T`, each parsed by its schema; other fields are dropped. */
export function objectOf<T extends object>(fields: { [K in keyof Required<T>]: Schema<T[K]> }): Schema<T> {
  return {
    parse: (value) => {
      if (!isObject(value)) {
        return { error: 'Expected an object.' };
      }

      return fieldsOf(value, fields) as Result<T>;
    },
  };
}

/**
 * An object of a view type `T` built by the server, kept whole, with the fields the reader depends on parsed by their schemas. The fields not named
 * are taken as `T` declares them, so name each field whose wrong type would break the reader.
 */
export function viewOf<T extends object>(fields: { [K in keyof T]?: Schema<T[K]> }): Schema<T> {
  return {
    parse: (value) => {
      if (!isObject(value)) {
        return { error: 'Expected an object.' };
      }

      const parsed = fieldsOf(value, fields as Record<string, Schema<unknown> | undefined>);

      return 'error' in parsed ? parsed : { value: value as T };
    },
  };
}
