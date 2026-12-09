import { describe, expect, it } from 'vitest';
import { OPERATION_KEPT_MS } from '../operations.js';
import { migrated } from './migrated.js';

describe('OperationQueries', () => {
  it('keeps one operation per sign-in, command and operation ID, and drops those older than they are kept', () => {
    const store = migrated.open();

    try {
      expect(store.operations.find('a', 'new-session', 'one')).toBeNull();
      store.operations.save('a', 'new-session', 'one', { input: 'i1', result: '{"workItemId":1}' }, 1_000);
      expect(store.operations.find('a', 'new-session', 'one')).toEqual({ input: 'i1', result: '{"workItemId":1}' });
      // Another sign-in or command has its own operations.
      expect(store.operations.find('b', 'new-session', 'one')).toBeNull();
      expect(store.operations.find('a', 'page-session', 'one')).toBeNull();
      expect(() => store.operations.save('a', 'new-session', 'one', { input: 'i2', result: '{}' }, 2_000)).toThrow();
      expect(store.operations.find('a', 'new-session', 'one')).toEqual({ input: 'i1', result: '{"workItemId":1}' });
      // A save drops the operations older than they are kept.
      store.operations.save('a', 'new-session', 'two', { input: 'i3', result: '{}' }, 1_000 + OPERATION_KEPT_MS);
      expect(store.operations.find('a', 'new-session', 'one')).not.toBeNull();
      store.operations.save('a', 'new-session', 'three', { input: 'i4', result: '{}' }, 1_001 + OPERATION_KEPT_MS);
      expect(store.operations.find('a', 'new-session', 'one')).toBeNull();
      expect(store.operations.find('a', 'new-session', 'two')).not.toBeNull();
    } finally {
      store.close();
    }
  });
});
