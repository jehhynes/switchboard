// The name each CLI gives a session (architecture.md § Web page, Earlier sessions), read by its provider's title reader.
import type { TitleReader } from '@switchboard/domain/contract/provider';
import type { Session } from '@switchboard/domain/model';

export interface SessionTitlesDeps {
  /** Each provider's title reader, by the provider's ID; a session of a provider without one has no name. */
  readers: ReadonlyMap<string, TitleReader>;
}

/** Each session's name as its CLI shows it, from its provider's reader; null while the CLI has named it nothing. `version` rises whenever a name changes. */
export class SessionTitles {
  #shown = new Map<string, string | null>();
  version = 0;

  constructor(private readonly deps: SessionTitlesDeps) {}

  title(session: Pick<Session, 'id' | 'provider' | 'nativeSessionId' | 'retiredIds' | 'cwd'>): string | null {
    const title = this.deps.readers.get(session.provider)?.title(session) ?? null;

    if (this.#shown.has(session.id) && this.#shown.get(session.id) !== title) {
      this.version++;
    }

    this.#shown.set(session.id, title);
    return title;
  }
}
