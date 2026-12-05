import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SessionTitles } from '../sessionTitles.js';

let dir: string;
let now = 0;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'server-session-titles-'));
  now = 1_000;
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

const lines = (...entries: object[]): string => entries.map((entry) => JSON.stringify(entry) + '\n').join('');
const claude = (id: string, nativeSessionId: string | null, retiredIds: string[] = []) => ({ id, provider: 'claude' as const, nativeSessionId, retiredIds, cwd: 'D:/repo' });
const codex = (id: string, nativeSessionId: string) => ({ id, provider: 'codex' as const, nativeSessionId, retiredIds: [], cwd: 'D:/repo' });
const titles = () => new SessionTitles({ projectsDir: join(dir, 'projects'), codexHome: join(dir, 'codex'), now: () => now });

function transcript(id: string, text: string): string {
  mkdirSync(join(dir, 'projects', 'D--repo'), { recursive: true });
  const path = join(dir, 'projects', 'D--repo', `${id}.jsonl`);

  writeFileSync(path, text);
  return path;
}

describe('the name each CLI gives a session (architecture.md § Web page, Earlier sessions)', () => {
  it("reads a Claude session's name from its transcript and counts each change of a shown name in version", () => {
    const path = transcript('n1', lines({ type: 'ai-title', aiTitle: 'First guess' }));
    const names = titles();

    expect(names.title(claude('s1', 'n1'))).toBe('First guess');
    expect(names.title(claude('s1', 'n1'))).toBe('First guess');
    expect(names.version).toBe(0);
    appendFileSync(path, lines({ type: 'custom-title', customTitle: 'Chosen' }));
    expect(names.title(claude('s1', 'n1'))).toBe('Chosen');
    expect(names.version).toBe(1);
    appendFileSync(path, lines({ type: 'custom-title', customTitle: 'Renamed' }));
    expect(names.title(claude('s1', 'n1'))).toBe('Renamed');
    expect(names.version).toBe(2);
  });

  it('forgets old names when a larger file replaces the Codex index', () => {
    mkdirSync(join(dir, 'codex'));
    const index = join(dir, 'codex', 'session_index.jsonl');
    const names = titles();

    writeFileSync(index, lines({ id: 't1', thread_name: 'Old', updated_at: '' }));
    expect(names.title(codex('s1', 't1'))).toBe('Old');
    writeFileSync(index, lines({ id: 't2', thread_name: 'Another thread with a long name', updated_at: '' }, { id: 't1', thread_name: 'Rewritten', updated_at: '' }));
    expect(names.title(codex('s1', 't1'))).toBe('Rewritten');
    writeFileSync(index, lines({ id: 't2', thread_name: 'Another thread with a long name, now longer still', updated_at: '' }));
    expect(names.title(codex('s1', 't1'))).toBeNull();
  });

  it('uses the latest name when the Codex index names a thread twice', () => {
    mkdirSync(join(dir, 'codex'));
    const index = join(dir, 'codex', 'session_index.jsonl');
    const names = titles();

    expect(names.title(codex('s1', 't1'))).toBeNull();
    writeFileSync(index, lines({ id: 't1', thread_name: 'Greet user', updated_at: '' }, { id: 't2', thread_name: 'Other', updated_at: '' }));
    expect(names.title(codex('s1', 't1'))).toBe('Greet user');
    appendFileSync(index, lines({ id: 't1', thread_name: 'Renamed thread', updated_at: '' }));
    expect(names.title(codex('s1', 't1'))).toBe('Renamed thread');
    expect(names.title(codex('s2', 't2'))).toBe('Other');
    // Without a Codex home no thread has a name.
    expect(new SessionTitles({ projectsDir: dir, now: () => now }).title(codex('s1', 't1'))).toBeNull();
  });
});
