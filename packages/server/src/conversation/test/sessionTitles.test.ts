import { describe, expect, it } from 'vitest';
import type { Session } from '@switchboard/domain/model';
import { SessionTitles } from '../sessionTitles.js';

const session = (id: string, provider: string, nativeSessionId: string) => ({ id, provider, nativeSessionId, retiredIds: [], cwd: 'D:/repo' });

/** Title readers whose names the test sets, by native session ID, with the sessions each was asked for. */
function readers() {
  const names = new Map<string, string>();
  const asked: string[] = [];
  const reader = (provider: string) => ({
    title: (one: Pick<Session, 'nativeSessionId'>) => {
      asked.push(`${provider} ${one.nativeSessionId}`);
      return names.get(one.nativeSessionId!) ?? null;
    },
  });

  return { names, asked, readers: new Map([['alpha', reader('alpha')], ['beta', reader('beta')]]) };
}

describe('the name each CLI gives a session (architecture.md § Web page, Earlier sessions)', () => {
  it("asks the session's own provider's reader and counts each change of a shown name in version", () => {
    const r = readers();
    const titles = new SessionTitles({ readers: r.readers });

    r.names.set('n1', 'First guess');
    expect(titles.title(session('s1', 'alpha', 'n1'))).toBe('First guess');
    expect(titles.title(session('s1', 'alpha', 'n1'))).toBe('First guess');
    expect(titles.version).toBe(0);
    r.names.set('n1', 'Chosen');
    expect(titles.title(session('s1', 'alpha', 'n1'))).toBe('Chosen');
    expect(titles.version).toBe(1);
    expect(titles.title(session('s2', 'beta', 'n2'))).toBeNull();
    r.names.set('n2', 'Named');
    expect(titles.title(session('s2', 'beta', 'n2'))).toBe('Named');
    expect(titles.version).toBe(2);
    expect(r.asked).toEqual(['alpha n1', 'alpha n1', 'alpha n1', 'beta n2', 'beta n2']);
  });

  it('gives a session of a provider without a reader no name', () => {
    const r = readers();

    r.names.set('n1', 'Named');
    expect(new SessionTitles({ readers: r.readers }).title(session('s1', 'gamma', 'n1'))).toBeNull();
    expect(r.asked).toEqual([]);
  });
});
