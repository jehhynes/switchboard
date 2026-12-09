// What the page keeps on this device (architecture.md § Web page): every read and write of local and session storage goes through here. It is
// best effort: a browser without storage, one that refuses it, or one out of space reads as nothing kept and refuses the write, and never
// throws to the feature, so a storage failure cannot fail a send, an upload or a draw.

/**
 * The longest value kept, in characters: a value past it is refused, so one runaway key cannot take the origin's whole quota (about 5 million
 * characters) from the others.
 */
export const STORED_CHARS = 1_000_000;

export interface DeviceStorage {
  /** The value kept under `key`, or null when none is or storage cannot be read. */
  read(key: string): string | null;
  /** The value kept under `key` parsed as JSON, or undefined when none is, storage cannot be read, or it is not JSON. */
  readJson(key: string): unknown;
  /** Keeps `value` under `key`; false when storage refused it, is missing, or the value is longer than {@link STORED_CHARS}. */
  write(key: string, value: string): boolean;
  /** Keeps `value` as JSON under `key`; false when it cannot be written as JSON or {@link write} refuses it. */
  writeJson(key: string, value: unknown): boolean;
  /** Drops the value kept under `key`; false when storage refused it or is missing. */
  remove(key: string): boolean;
}

/** Device storage over the storage `area` returns, read again on each call; reading it may throw, as a sandboxed page's does. */
export function deviceStorage(area: () => Storage | undefined): DeviceStorage {
  const read = (key: string): string | null => {
    try {
      return area()?.getItem(key) ?? null;
    } catch {
      return null;
    }
  };
  const write = (key: string, value: string): boolean => {
    if (value.length > STORED_CHARS) {
      return false;
    }

    try {
      const storage = area();

      storage?.setItem(key, value);

      return storage !== undefined;
    } catch {
      return false;
    }
  };

  return {
    read,
    readJson(key) {
      const text = read(key);

      try {
        return text === null ? undefined : (JSON.parse(text) as unknown);
      } catch {
        return undefined;
      }
    },
    write,
    writeJson(key, value) {
      let text: string | undefined;

      try {
        text = JSON.stringify(value);
      } catch {
        return false;
      }

      return text !== undefined && write(key, text);
    },
    remove(key) {
      try {
        const storage = area();

        storage?.removeItem(key);

        return storage !== undefined;
      } catch {
        return false;
      }
    },
  };
}

/** This device's local storage, kept over reloads and shared by its pages. */
export const device = deviceStorage(() => globalThis.localStorage);
/** This tab's session storage, kept over its reloads only. */
export const tabStorage = deviceStorage(() => globalThis.sessionStorage);

