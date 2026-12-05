import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';

/**
 * Databases that start at the final schema without running the migrations, for tests: migrating a new database takes about 40 ms, copying a
 * migrated one about 2 ms. `open` is the production open, which migrates one template per test file. `open()` and `connect()` give an
 * in-memory copy of it as a store or a bare connection, and `write` copies it to a new file. A migration test migrates its own database.
 */
export function migratedStores<T extends { close(): void }>(open: (path: string) => T): { open(): T; connect(): DatabaseSync; write(file: string): void } {
  const { DatabaseSync: Database } = process.getBuiltinModule('node:sqlite');
  let template: DatabaseSync | undefined;

  // A named in-memory database with a shared cache lasts while any connection to it is open, so one connection can fill it for another.
  const memory = (): string => `file:switchboard-test-${randomUUID()}?mode=memory&cache=shared`;

  const write = (target: string): void => {
    if (template === undefined) {
      const path = memory();
      const db = new Database(path);

      try {
        open(path).close();
      } catch (error) {
        db.close();
        throw error;
      }

      template = db;
    }

    template.exec(`VACUUM INTO '${target.replaceAll("'", "''")}'`);
  };

  const copy = (): { path: string; db: DatabaseSync } => {
    const path = memory();
    const db = new Database(path);

    try {
      write(path);
    } catch (error) {
      db.close();
      throw error;
    }

    return { path, db };
  };

  return {
    open() {
      const { path, db } = copy();

      // `db` holds the copy until the store's own connection has it.
      try {
        return open(path);
      } finally {
        db.close();
      }
    },
    connect: () => copy().db,
    write,
  };
}
