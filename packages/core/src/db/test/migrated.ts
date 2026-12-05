import { migratedStores } from '../../../../../tools/migrated-stores.js';
import { Store } from '../store.js';

/** Stores and connections at the final schema, copied from one database migrated per test file. */
export const migrated = migratedStores((path) => Store.open(path));
