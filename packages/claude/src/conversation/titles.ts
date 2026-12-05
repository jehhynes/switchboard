// The name Claude Code gives a session (architecture.md § Web page, Earlier sessions), read from its transcript and cached by file size, so only
// what was appended since is read and a rename shows on the page's next poll.
import { jsonObject, readTail } from '@switchboard/conversation';
import type { Tail } from '@switchboard/conversation';
import type { Session } from '@switchboard/core';
import { findTranscript } from '../sessions/transcript.js';

/** How long a Claude session whose transcript was not found waits before it is looked for again. */
export const TRANSCRIPT_RETRY_MS = 10_000;

/** A Claude transcript's names so far: the latest `custom-title` (from /rename or a launch's --name) and the latest `ai-title`. */
interface ClaudeTail extends Tail {
  manual: string | null;
  auto: string | null;
}

export interface ClaudeTitlesDeps {
  /** Claude's `projects` folder. */
  projectsDir: string;
  now(): number;
}

/** Each Claude session's name: its transcript's latest `custom-title`, else its latest `ai-title`; null while it has none. */
export class ClaudeTitles {
  #tails = new Map<string, ClaudeTail | { missingAt: number }>();

  constructor(private readonly deps: ClaudeTitlesDeps) {}

  /** The newest transcript of the session that has a name: its own, else one it was resumed or forked from. */
  title(session: Pick<Session, 'nativeSessionId' | 'retiredIds' | 'cwd'>): string | null {
    const ids = [...(session.nativeSessionId === null ? [] : [session.nativeSessionId]), ...[...session.retiredIds].reverse()];

    for (const id of ids) {
      const tail = this.#tail(id, session.cwd);
      const title = tail === null ? null : (tail.manual ?? tail.auto);

      if (title !== null) {
        return title;
      }
    }

    return null;
  }

  #tail(nativeId: string, cwd: string): ClaudeTail | null {
    let tail = this.#tails.get(nativeId);

    if (tail === undefined || ('missingAt' in tail && this.deps.now() - tail.missingAt >= TRANSCRIPT_RETRY_MS)) {
      const found = findTranscript(this.deps.projectsDir, cwd, nativeId);

      tail = found === null ? { missingAt: this.deps.now() } : { path: found.path, offset: 0, size: -1, mtimeMs: -1, manual: null, auto: null };
      this.#tails.set(nativeId, tail);
    }

    if ('missingAt' in tail) {
      return null;
    }

    const claude = tail;

    readTail(claude, () => { claude.manual = null; claude.auto = null; }, (line) => {
      if (!line.includes('-title"')) return;
      const entry = jsonObject(line);
      const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);

      if (entry?.['type'] === 'custom-title') claude.manual = text(entry['customTitle']) ?? claude.manual;
      else if (entry?.['type'] === 'ai-title') claude.auto = text(entry['aiTitle']) ?? claude.auto;
    });

    return claude;
  }
}
