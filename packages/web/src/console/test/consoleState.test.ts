import { describe, expect, it } from 'vitest';
import { consoleNote } from '../consoleState.js';
import { session } from '../../test/pageFixtures.js';

describe('console state', () => {

  it('says why a session has no console without loading it', () => {
    expect(consoleNote(null)).toBe('No session has started yet.');
    expect(consoleNote(session({ provider: 'codex' }))).toBeNull();
    expect(consoleNote(session({ conversation: 'none' }))).toContain('is not a held session');
    expect(consoleNote(session({ provider: 'claude' }))).toBeNull();
  });
});
