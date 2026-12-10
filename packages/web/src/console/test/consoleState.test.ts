import { describe, expect, it } from 'vitest';
import { consoleNote } from '../consoleState.js';
import { session } from '../../test/pageFixtures.js';

describe('console state', () => {

  it('says why a session has no console without loading it', () => {
    expect(consoleNote(null)).toBe('No session has started yet.');
    expect(consoleNote(session({ provider: 'codex' }))).toBeNull();
    expect(consoleNote(session({ conversation: 'none', reason: null }))).toContain('No console is available for this session.');
    // The server's reason, such as for a session whose start failed, which is no session Volant Code did not hold.
    expect(consoleNote(session({ state: 'ended', conversation: 'none', reason: 'The session never started.' }))).toBe('The session never started.');
    expect(consoleNote(session({ provider: 'claude' }))).toBeNull();
  });
});
