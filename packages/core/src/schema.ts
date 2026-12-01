/** A value, or why there is none. */
export type Result<T> = { value: T } | { error: string };

/** Parses untrusted data into a `T`. */
export interface Schema<T> {
  parse(value: unknown): Result<T>;
}
