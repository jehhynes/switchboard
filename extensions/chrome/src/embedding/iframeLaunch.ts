import { frameUrl } from '@switchboard/shared/routes/embedding';
import { iframeTab } from './iframe.js';

export interface HostTab { id?: number; windowId?: number; url?: string; pendingUrl?: string }
export interface IframeLaunchDeps {
  remote: string | null;
  host: string;
  tabs(): Promise<HostTab[]>;
  create(url: string): Promise<unknown>;
  update(id: number, url?: string): Promise<unknown>;
  focus(window: number): Promise<unknown>;
}
/** Serializes launches so rapid clicks reuse one verified host for this server. */
export class IframeLauncher {
  #queue: Promise<unknown> = Promise.resolve();
  constructor(private readonly deps: IframeLaunchDeps) {}
  /** Opens or reuses the host for `origin`'s page on work item `item` (null for none) with `link` selected. */
  open(origin: string, item: unknown, link: unknown): Promise<void> {
    const next = this.#queue.then(async () => {
      if (item !== null && !(Number.isSafeInteger(item) && (item as number) > 0)) throw new Error('Invalid work item.');
      if (!frameUrl(link, origin)) throw new Error('Invalid web link.');
      const target = new URL(this.deps.host);
      target.searchParams.set('origin', origin);
      const selection = new URLSearchParams();
      if (typeof item === 'number') selection.set('workItemId', String(item));
      selection.set('url', link);
      selection.set('request', crypto.randomUUID());
      target.hash = selection.toString();
      if (iframeTab(target.href, this.deps.remote)?.origin !== origin) throw new Error('Invalid Switchboard origin.');
      const tab = (await this.deps.tabs()).find((one) => {
        const page = iframeTab(one.pendingUrl ?? one.url, this.deps.remote);
        return one.id !== undefined && page?.hosted === true && page.origin === origin;
      });
      if (tab?.id === undefined) await this.deps.create(target.href);
      else {
        await this.deps.update(tab.id, target.href);
        if (tab.windowId !== undefined) await this.deps.focus(tab.windowId);
      }
    });
    this.#queue = next.catch(() => undefined);
    return next;
  }
}
