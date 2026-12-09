export type HostAccess = 'enabled' | 'offline' | 'refused';

/** A refusal whose cause is known, as the note to show. */
export interface HostRefusal {
  refused: string;
}

export interface IframeHostAccessDeps {
  probe(): Promise<HostAccess | HostRefusal>;
  remembered(): Promise<boolean>;
  remember(value: boolean): Promise<void>;
  authority(enabled: boolean): void;
  shell(visible: boolean): void;
  note(text: string | null): void;
  leave(): void;
}

/** An earlier verification permits only the cached shell; website frames still need live authority. */
export class IframeHostAccess {
  #pending: Promise<void> | null = null;
  #stopped = false;
  constructor(private readonly deps: IframeHostAccessDeps) {}
  refresh(): Promise<void> {
    if (this.#pending !== null || this.#stopped) return Promise.resolve();
    this.#pending = this.#refresh().finally(() => { this.#pending = null; });
    return this.#pending;
  }
  async #refresh(): Promise<void> {
    try {
      const probed = await this.deps.probe();
      const access = typeof probed === 'string' ? probed : 'refused';
      if (this.#stopped) return;
      this.deps.authority(access === 'enabled');
      if (access === 'enabled') {
        await this.deps.remember(true);
        if (this.#stopped) return;
        this.deps.shell(true);
        this.deps.note(null);
      } else if (access === 'offline' && await this.deps.remembered()) {
        if (this.#stopped) return;
        this.deps.shell(true);
        this.deps.note(null);
      } else {
        if (access === 'refused') await this.deps.remember(false);
        this.deps.shell(false);
        this.deps.note(access === 'offline'
          ? 'Cannot reach Volant Code. Connect once to verify this server, then retry.'
          : typeof probed === 'string' ? 'Sign in to Volant Code and enable Embedded browser tabs, then retry.' : probed.refused);
      }
    } catch {
      if (this.#stopped) return;
      this.deps.authority(false);
      this.deps.shell(false);
      this.deps.note('Cannot read the extension’s saved server. Reload the extension and retry.');
    }
  }
  async leave(): Promise<void> {
    this.#stopped = true;
    this.deps.authority(false);
    // A check already saving verification must finish before it is removed.
    await this.#pending;
    try {
      await this.deps.remember(false);
      this.deps.leave();
    } catch {
      this.deps.shell(false);
      this.deps.note('Cannot clear the saved server. Reload the extension and retry.');
    }
  }
}
