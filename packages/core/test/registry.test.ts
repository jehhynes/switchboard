import { describe, expect, it } from 'vitest';
import { registry } from '../src/registry.js';

describe('registry', () => {
  it('gets each entry by ID and lists them in the order they were added', () => {
    const kinds = registry<string>();
    kinds.add('ben', 'Ben');
    kinds.add('ada', 'Ada');

    expect(kinds.get('ada')).toBe('Ada');
    expect(kinds.get('acme')).toBeUndefined();
    expect(kinds.all()).toEqual([
      ['ben', 'Ben'],
      ['ada', 'Ada'],
    ]);
  });

  it('refuses a duplicate ID and keeps the first entry', () => {
    const kinds = registry<string>();
    kinds.add('ada', 'Ada');

    expect(() => kinds.add('ada', 'Other')).toThrow('ada is already registered.');
    expect(kinds.all()).toEqual([['ada', 'Ada']]);
  });

  it('does not change when a caller changes the list it returned', () => {
    const kinds = registry<string>();
    kinds.add('ada', 'Ada');
    (kinds.all() as [string, string][]).pop();

    expect(kinds.all()).toEqual([['ada', 'Ada']]);
  });
});
