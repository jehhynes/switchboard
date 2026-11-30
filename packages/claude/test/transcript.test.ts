import { readdirSync, statSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { findTranscript, projectSlug } from '../src/transcript.js';

vi.mock('node:fs', () => ({ readdirSync: vi.fn(), statSync: vi.fn() }));

beforeEach(() => vi.resetAllMocks());

describe('transcript location', () => {
  it('uses the project slug and prefers its exact case over another match', () => {
    expect(projectSlug('D:\\work\\example')).toBe('D--work-example');
    vi.mocked(readdirSync).mockReturnValue(['d--work-example', 'D--work-example'] as never);
    vi.mocked(statSync).mockReturnValue({ mtimeMs: 123 } as never);

    expect(findTranscript('/projects', 'D:\\work\\example', 'session-1')).toEqual({ path: '/projects/D--work-example/session-1.jsonl', writtenAt: 123 });
    expect(statSync).toHaveBeenCalledExactlyOnceWith('/projects/D--work-example/session-1.jsonl');
  });

  it('tries a case-insensitive match when the exact path has no transcript', () => {
    vi.mocked(readdirSync).mockReturnValue(['D--work-example', 'd--work-example', 'other'] as never);
    vi.mocked(statSync).mockImplementationOnce(() => { throw new Error('missing'); }).mockReturnValue({ mtimeMs: 456 } as never);

    expect(findTranscript('/projects', 'D:\\work\\example', 'session-1')).toEqual({ path: '/projects/d--work-example/session-1.jsonl', writtenAt: 456 });
    expect(statSync).toHaveBeenCalledTimes(2);
  });

  it('returns no transcript for an unrelated project, missing file or unreadable directory', () => {
    vi.mocked(readdirSync).mockReturnValue(['other'] as never);
    expect(findTranscript('/projects', 'D:\\work\\example', 'session-1')).toBeNull();
    expect(statSync).not.toHaveBeenCalled();

    vi.mocked(readdirSync).mockReturnValue(['D--work-example'] as never);
    vi.mocked(statSync).mockImplementation(() => { throw new Error('missing'); });
    expect(findTranscript('/projects', 'D:\\work\\example', 'session-1')).toBeNull();

    vi.mocked(readdirSync).mockImplementation(() => { throw new Error('unreadable'); });
    expect(findTranscript('/projects', 'D:\\work\\example', 'session-1')).toBeNull();
  });
});
