import { readFileSync } from 'node:fs';

/**
 * The schema the migration chain reached at version 112, as SQLite stored it, recorded before the chain left the code. A database at that
 * version is opened as the current schema.
 */
export const RECORDED_SCHEMA = readFileSync(new URL('./fixtures/schema-112.sql', import.meta.url), 'utf8');
