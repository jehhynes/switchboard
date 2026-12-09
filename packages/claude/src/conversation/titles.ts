// The name Claude Code gives a session (architecture.md § Web page, Earlier sessions), read from its transcript through a cursor the session's
// other reads also feed, so only what was appended since is read and a rename shows on the page's next poll.
import type { Session } from '@switchboard/domain/model';
import type { ClaudeTranscripts, TranscriptCursor, TranscriptFile, TranscriptLine } from '../transcript/file.js';

/** How long a Claude session whose transcript was not found waits before it is looked for again. */
export const TRANSCRIPT_RETRY_MS = 10_000;

/** A Claude transcript's names so far: the latest `custom-title` (from /rename or a launch's --name) and the latest `ai-title`. */
interface Names {
  file: TranscriptFile;
  cursor: TranscriptCursor;
  manual: string | null;
  auto: string | null;
}

export interface ClaudeTitlesDeps {
  transcripts: Pick<ClaudeTranscripts, 'file'>;
  now(): number;
}

/** Each Claude session's name: its transcript's latest `custom-title`, else its latest `ai-title`; null while it has none. */
export class ClaudeTitles {
  #names = new Map<string, Names | { missingAt: number }>();

  constructor(private readonly deps: ClaudeTitlesDeps) {}

  /** The newest transcript of the session that has a name: its own, else one it was resumed from. */
  title(session: Pick<Session, 'nativeSessionId' | 'retiredIds' | 'cwd'>): string | null {
    const ids = [...(session.nativeSessionId === null ? [] : [session.nativeSessionId]), ...[...session.retiredIds].reverse()];

    for (const id of ids) {
      const names = this.#read(id, session.cwd);
      const title = names === null ? null : (names.manual ?? names.auto);

      if (title !== null) {
        return title;
      }
    }

    return null;
  }

  /** The transcript's names after one more bounded batch of it. */
  #read(nativeId: string, cwd: string): Names | null {
    let names = this.#names.get(nativeId);

    if (names === undefined || ('missingAt' in names && this.deps.now() - names.missingAt >= TRANSCRIPT_RETRY_MS)) {
      const file = this.deps.transcripts.file(cwd, nativeId);

      if (file === null) {
        names = { missingAt: this.deps.now() };
      } else {
        const found: Names = { file, cursor: file.cursor({ at: 0 }, (lines, restarted) => readNames(found, lines, restarted)), manual: null, auto: null };

        names = found;
      }

      this.#names.set(nativeId, names);
    }

    if ('missingAt' in names) {
      return null;
    }

    names.file.readBatch(names.cursor);

    return names;
  }
}

function readNames(names: Names, lines: readonly TranscriptLine[], restarted: boolean): void {
  if (restarted) {
    names.manual = null;
    names.auto = null;
  }

  const text = (value: unknown): string | null => (typeof value === 'string' && value.trim() !== '' ? value.trim() : null);

  for (const line of lines) {
    if (!line.text.includes('-title"')) continue;
    const entry = line.json;

    if (entry?.['type'] === 'custom-title') names.manual = text(entry['customTitle']) ?? names.manual;
    else if (entry?.['type'] === 'ai-title') names.auto = text(entry['aiTitle']) ?? names.auto;
  }
}
