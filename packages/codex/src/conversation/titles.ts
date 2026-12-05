// The name Codex gives a thread (architecture.md § Web page, Earlier sessions), read from its `session_index.jsonl` and cached by file size, so only
// what was appended since is read and a rename shows on the page's next poll.
import { join } from 'node:path';
import { jsonObject, readTail } from '@switchboard/conversation';
import type { Tail } from '@switchboard/conversation';
import type { Session } from '@switchboard/core';

/** Codex's `session_index.jsonl`: one line per name it gives a thread, the latest a thread's name. */
interface CodexIndex extends Tail {
  names: Map<string, string>;
}

export interface CodexTitlesDeps {
  /** Codex's home, `CODEX_HOME` or `~/.codex`. */
  codexHome: string;
}

/** Each Codex session's name: its thread's latest `thread_name` in `session_index.jsonl`; null while Codex has named it nothing. */
export class CodexTitles {
  #index: CodexIndex | null = null;

  constructor(private readonly deps: CodexTitlesDeps) {}

  title(session: Pick<Session, 'nativeSessionId'>): string | null {
    if (session.nativeSessionId === null) {
      return null;
    }

    const index = (this.#index ??= { path: join(this.deps.codexHome, 'session_index.jsonl'), offset: 0, size: -1, mtimeMs: -1, names: new Map() });

    readTail(index, () => index.names.clear(), (line) => {
      const entry = jsonObject(line);

      if (typeof entry?.['id'] === 'string' && typeof entry['thread_name'] === 'string' && entry['thread_name'].trim() !== '') {
        index.names.set(entry['id'], entry['thread_name'].trim());
      }
    });

    return index.names.get(session.nativeSessionId) ?? null;
  }
}
