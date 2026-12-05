// The name each CLI gives a session (architecture.md § Web page, Earlier sessions), read from the files the CLI keeps and cached by file size, so
// only what was appended since is read and a rename shows on the page's next poll.
import { join } from 'node:path';
import { ClaudeTitles } from '@switchboard/claude';
import { jsonObject, readTail } from '@switchboard/conversation';
import type { Tail } from '@switchboard/conversation';
import type { Session } from '@switchboard/core';

/** Codex's `session_index.jsonl`: one line per name it gives a thread, the latest a thread's name. */
interface CodexIndex extends Tail {
  names: Map<string, string>;
}

export interface SessionTitlesDeps {
  /** Claude's `projects` folder. */
  projectsDir: string;
  /** Codex's home, `CODEX_HOME` or `~/.codex`; without it no Codex session has a name. */
  codexHome?: string;
  now(): number;
}

/**
 * Each session's name as its CLI shows it: for Claude Code its transcript's latest `custom-title`, else its latest `ai-title` (`ClaudeTitles`); for
 * Codex the thread's latest `thread_name` in `session_index.jsonl`; null while the CLI has named it nothing. `version` rises whenever a name changes.
 */
export class SessionTitles {
  readonly #claude: ClaudeTitles;
  #codex: CodexIndex | null = null;
  #shown = new Map<string, string | null>();
  version = 0;

  constructor(private readonly deps: SessionTitlesDeps) {
    this.#claude = new ClaudeTitles({ projectsDir: deps.projectsDir, now: () => deps.now() });
  }

  title(session: Pick<Session, 'id' | 'provider' | 'nativeSessionId' | 'retiredIds' | 'cwd'>): string | null {
    const title = session.provider === 'codex' ? this.#codexTitle(session.nativeSessionId) : this.#claude.title(session);

    if (this.#shown.has(session.id) && this.#shown.get(session.id) !== title) {
      this.version++;
    }

    this.#shown.set(session.id, title);
    return title;
  }

  #codexTitle(threadId: string | null): string | null {
    if (threadId === null || this.deps.codexHome === undefined) {
      return null;
    }

    const index = (this.#codex ??= { path: join(this.deps.codexHome, 'session_index.jsonl'), offset: 0, size: -1, mtimeMs: -1, names: new Map() });

    readTail(index, () => index.names.clear(), (line) => {
      const entry = jsonObject(line);

      if (typeof entry?.['id'] === 'string' && typeof entry['thread_name'] === 'string' && entry['thread_name'].trim() !== '') {
        index.names.set(entry['id'], entry['thread_name'].trim());
      }
    });

    return index.names.get(threadId) ?? null;
  }
}
