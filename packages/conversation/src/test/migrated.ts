import { Store } from '@switchboard/core';
import { migratedStores } from '../../../../tools/migrated-stores.js';

/** Stores at the final schema, copied from one database migrated per test file. */
export const migrated = migratedStores((path) => Store.open(path));
