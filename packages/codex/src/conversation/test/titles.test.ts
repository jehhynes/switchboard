import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CodexTitles } from '../titles.js';

let dir: string;
let index: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'codex-titles-'));
  mkdirSync(join(dir, 'codex'));
  index = join(dir, 'codex', 'session_index.jsonl');
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

const lines = (...entries: object[]): string => entries.map((entry) => JSON.stringify(entry) + '\n').join('');
const thread = (nativeSessionId: string | null) => ({ nativeSessionId });
const titles = () => new CodexTitles({ codexHome: join(dir, 'codex') });

describe('the name Codex gives a thread (architecture.md § Web page, Earlier sessions)', () => {
  it('forgets old names when a larger file replaces the index', () => {
    const names = titles();

    writeFileSync(index, lines({ id: 't1', thread_name: 'Old', updated_at: '' }));
    expect(names.title(thread('t1'))).toBe('Old');
    writeFileSync(index, lines({ id: 't2', thread_name: 'Another thread with a long name', updated_at: '' }, { id: 't1', thread_name: 'Rewritten', updated_at: '' }));
    expect(names.title(thread('t1'))).toBe('Rewritten');
    writeFileSync(index, lines({ id: 't2', thread_name: 'Another thread with a long name, now longer still', updated_at: '' }));
    expect(names.title(thread('t1'))).toBeNull();
  });

  it('uses the latest name when the index names a thread twice, and none for a session without a thread or a blank name', () => {
    const names = titles();

    expect(names.title(thread('t1'))).toBeNull();
    writeFileSync(index, lines({ id: 't1', thread_name: 'Greet user', updated_at: '' }, { id: 't2', thread_name: 'Other', updated_at: '' }, { id: 't3', thread_name: '  ', updated_at: '' }));
    expect(names.title(thread('t1'))).toBe('Greet user');
    appendFileSync(index, lines({ id: 't1', thread_name: 'Renamed thread', updated_at: '' }));
    expect(names.title(thread('t1'))).toBe('Renamed thread');
    expect(names.title(thread('t2'))).toBe('Other');
    expect(names.title(thread('t3'))).toBeNull();
    expect(names.title(thread(null))).toBeNull();
  });
});
