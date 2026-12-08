import { Store } from '../db/store.js';
import { migratedStores } from '../../../../tools/migrated-stores.js';

/** Stores at the current schema, copied from one database created per test file. */
export const migrated = migratedStores((path) => Store.open(path));
