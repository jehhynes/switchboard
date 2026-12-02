import { frameUrl } from './iframeUrl.js';
import { BROWSER_PORT } from '../hub.js';
import type { HostAccess, HostRefusal } from './iframeHostAccess.js';
import { BROWSER_EXTENSION_ID } from '@switchboard/core/hubRecord';
export const IFRAME_HOST_PATH = '/iframeHost.html';
export const IFRAME_EXTENSION_ORIGIN = `chrome-extension://${BROWSER_EXTENSION_ID}`;

/** A host page is fixed extension code, and names only the Switchboard origin it contains. */
export function iframeTab(url: string | undefined, remote: string | null): { origin: string; hosted: boolean } | null {
  const origin = iframePage(url, remote);
  if (origin !== null) return { origin, hosted: false };
  try {
    const host = new URL(url!);
    const page = host.searchParams.get('origin');
    if (
      host.protocol === 'chrome-extension:' &&
      host.host === new URL(IFRAME_EXTENSION_ORIGIN).host &&
      host.pathname === IFRAME_HOST_PATH &&
      page !== null &&
      iframePage(`${page}/page/`, remote) === page
    )
      return { origin: page, hosted: true };
  } catch {
    /* Not an extension host. */
  }
  return null;
}

const SIGNED_OUT = 'This browser is not signed in to Switchboard. Sign in, then retry.';
const DISABLED = 'Embedded browser tabs is off. Turn it on in Settings › Advanced, then retry.';
export const REASON_MS = 2_000;

/**
 * Whether the hub lets this origin's host page run, with the cause of a refusal the hub explains: no sign-in (401), its own reason for
 * refusing the address (403), or the setting off. Local origins are vouched for by the fixed hub endpoint, never by the requesting page's server.
 */
export function iframeProbe(fetchUrl: (url: string) => Promise<Response>, origin: string, remote: string | null): Promise<HostAccess | HostRefusal> {
  return probe(fetchUrl, origin, remote, true);
}

/** `explain` reads a 403's body for the hub's reason, for at most REASON_MS; without it a refusal's status alone answers, so no caller waits on a body. */
async function probe(fetchUrl: (url: string) => Promise<Response>, origin: string, remote: string | null, explain: boolean): Promise<HostAccess | HostRefusal> {
  if (iframePage(`${origin}/page/`, remote) !== origin) return 'refused';
  const read = async (url: string): Promise<{ body: unknown } | 'offline' | 'refused' | HostRefusal> => {
    let response: Response;
    try { response = await fetchUrl(url); } catch { return 'offline'; }
    if ([502, 503, 504].includes(response.status)) return 'offline';
    if (response.status === 401) return { refused: SIGNED_OUT };
    if (response.status === 403) {
      if (!explain) return 'refused';
      let timer: ReturnType<typeof setTimeout> | undefined;
      const error = await Promise.race([
        response.json().then((body: unknown) => (body as { error?: unknown } | null)?.error, () => undefined),
        new Promise<undefined>((done) => { timer = setTimeout(() => done(undefined), REASON_MS); }),
      ]);
      clearTimeout(timer);
      return typeof error === 'string' && error !== '' ? { refused: `Switchboard refused: ${error.slice(0, 300)}` } : 'refused';
    }
    if (!response.ok) return 'refused';
    try { return { body: await response.json() }; } catch { return 'refused'; }
  };
  if (remote === null) {
    const response = await read(`http://127.0.0.1:${BROWSER_PORT}/iframe`);
    if (typeof response === 'string' || 'refused' in response) return response;
    const state = response.body as { enabled?: unknown; origins?: unknown } | null;
    if (state === null || !Array.isArray(state.origins) || !state.origins.includes(origin)) return 'refused';
    if (state.enabled !== true) return state.enabled === false ? { refused: DISABLED } : 'refused';
  }
  const response = await read(`${origin}/v1/browser/iframe`);
  if (typeof response === 'string' || 'refused' in response) return response;
  const enabled = (response.body as { enabled?: unknown } | null)?.enabled;
  return enabled === true ? 'enabled' : enabled === false ? { refused: DISABLED } : 'refused';
}

export async function iframeAccess(fetchUrl: (url: string) => Promise<Response>, origin: string, remote: string | null): Promise<HostAccess> {
  const probed = await probe(fetchUrl, origin, remote, false);
  return typeof probed === 'string' ? probed : 'refused';
}

/**
 * Whether the hub enables this origin, within one HUB_CHECK_MS deadline across every address it asks. At the deadline it rejects and aborts
 * the fetch in flight.
 */
export async function iframeEnabled(fetchUrl: (url: string, signal: AbortSignal) => Promise<Response>, origin: string, remote: string | null): Promise<boolean> {
  const deadline = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      iframeAccess((url) => fetchUrl(url, deadline.signal), origin, remote),
      new Promise<never>((_, fail) => { timer = setTimeout(() => { fail(new Error('The hub did not answer.')); deadline.abort(); }, HUB_CHECK_MS); }),
    ]) === 'enabled';
  } finally {
    clearTimeout(timer);
  }
}

/** Header changes stay inside a verified extension host, except the service-worker rule for IFRAME_WORKER_HOSTS; its Switchboard child keeps its CSP. */
export interface IframeRule {
  id: number;
  priority: number;
  action: { type: 'modifyHeaders'; responseHeaders: Array<{ header: string; operation: 'remove' }> } | { type: 'allow' };
  condition: { tabIds: number[]; topDomains: string[]; regexFilter?: string; urlFilter?: string; initiatorDomains?: string[]; resourceTypes: ['sub_frame'] | ['xmlhttprequest'] };
}
export interface IframeSender {
  origin?: string;
  url?: string;
  frameId?: number;
  tab?: { id?: number };
}
export interface IframeLease {
  origin: string;
  until: number;
  rules?: number[];
}
export interface IframeRulesDeps {
  origin: string | null;
  now(): number;
  tab(id: number): Promise<string | undefined>;
  enabled(origin: string): Promise<boolean>;
  leases(): Promise<Record<string, IframeLease>>;
  save(leases: Record<string, IframeLease>): Promise<void>;
  rules(): Promise<Array<{ id: number }>>;
  update(removeRuleIds: number[], addRules: IframeRule[]): Promise<void>;
}
export const IFRAME_LEASE_MS = 90_000;
/** The deadline for a hub check of the setting and sign-in. */
export const HUB_CHECK_MS = 5_000;

export function iframeRule(tabId: number, host: string, id: number): IframeRule {
  const hostname = new URL(`http://${host}`).hostname;
  const escaped = host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return {
    id,
    priority: 1,
    action: {
      type: 'modifyHeaders',
      responseHeaders: [
        { header: 'x-frame-options', operation: 'remove' },
        { header: 'content-security-policy', operation: 'remove' },
      ],
    },
    // topDomains (Chrome 145+) keeps the rule from applying after the tab navigates away, before onUpdated runs.
    condition: { tabIds: [tabId], topDomains: [BROWSER_EXTENSION_ID], initiatorDomains: [BROWSER_EXTENSION_ID, hostname], regexFilter: `^https?://${escaped}/`, resourceTypes: ['sub_frame'] },
  };
}

/** The exact hosts whose own service worker gets the X-Frame-Options exception below, because the exception is not bound to the tab (operator decision 2026-11-24). */
export const IFRAME_WORKER_HOSTS: readonly string[] = ['desk.zoho.com'];

/**
 * Zoho Desk answers navigations in its scope from its own service worker. That worker's network fetch has no tab (-1), the
 * xmlhttprequest type, and the site's own domain as its top domain when the site navigates its frame, so the frame's rule misses it and the
 * response keeps its X-Frame-Options refusal (mechanics M153). This rule removes only X-Frame-Options and leaves CSP alone, so a
 * CSP frame-ancestors refusal served this way still refuses. A worker fetch has no tab, and Chrome takes its top domain from its initiator, so
 * the rule cannot tell this frame from the same site framed elsewhere: while the lease lasts, any page of that exact host its worker serves can
 * be framed by any site, and its other worker fetches lose the header too.
 */
export function iframeWorkerRule(host: string, id: number): IframeRule {
  const hostname = new URL(`http://${host}`).hostname;
  const escaped = host.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return {
    id,
    priority: 1,
    action: { type: 'modifyHeaders', responseHeaders: [{ header: 'x-frame-options', operation: 'remove' }] },
    condition: { tabIds: [-1], topDomains: [BROWSER_EXTENSION_ID, hostname], initiatorDomains: [BROWSER_EXTENSION_ID, hostname], regexFilter: `^https?://${escaped}/`, resourceTypes: ['xmlhttprequest'] },
  };
}

export function iframePageRule(tabId: number, origin: string, id: number): IframeRule {
  const page = new URL(origin);
  const filter = page.hostname === 'localhost' || page.hostname === '127.0.0.1'
    ? { regexFilter: `^${page.protocol}//(localhost|127\\.0\\.0\\.1):${page.port}/` }
    : { urlFilter: `|${origin}/` };
  return {
    id,
    priority: 2,
    action: { type: 'allow' },
    condition: { tabIds: [tabId], topDomains: [new URL(IFRAME_EXTENSION_ORIGIN).hostname], ...filter, resourceTypes: ['sub_frame'] },
  };
}

export function iframePage(url: string | undefined, remote: string | null): string | null {
  try {
    const page = new URL(url!);
    return page.pathname === '/page/' &&
      page.username === '' &&
      page.password === '' &&
      (remote === null ? /^http:\/\/(127\.0\.0\.1|localhost):\d+$/.test(page.origin) : page.origin === remote)
      ? page.origin
      : null;
  } catch {
    return null;
  }
}

/**
 * All rule and lease changes are serialized, including navigation and sign-out cleanup. Hub checks run outside that queue with a deadline, so
 * closing, navigation and expiry never wait on the hub; the queue rechecks the tab and the lease after the wait.
 */
export class IframeRules {
  #queue: Promise<unknown> = Promise.resolve();
  /** Per tab, the latest enable; a disable or closure clears it, and an enable installs only while it is still the latest. */
  #enabling = new Map<number, object>();
  /**
   * Per tab, the identity of the lease the last enable installed. A removal that decided on an older view, after a hub check or a tab lookup,
   * removes the lease only while it is still that one.
   */
  #installed = new Map<number, object>();
  constructor(private readonly deps: IframeRulesDeps) {}
  #run<T>(run: () => Promise<T>): Promise<T> {
    const next = this.#queue.then(run);
    this.#queue = next.catch(() => undefined);
    return next;
  }
  /** Rejects when the hub does not answer within HUB_CHECK_MS. */
  async #enabled(origin: string): Promise<boolean> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        this.deps.enabled(origin),
        new Promise<never>((_, fail) => { timer = setTimeout(() => fail(new Error('The hub did not answer.')), HUB_CHECK_MS); }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
  external(message: unknown, sender: IframeSender): Promise<{ ok?: true; error?: string }> {
    const type = (message as { type?: unknown } | null)?.type;
    const id = sender.tab?.id;
    const origin = iframePage(sender.url, this.deps.origin);
    if ((type !== 'iframe-enable' && type !== 'iframe-disable' && type !== 'iframe-launch' && type !== 'iframe-check') || !Number.isInteger(id) || id! < 0 || origin === null || origin !== sender.origin) {
      return Promise.resolve({ error: 'Only the Switchboard page can enable the iframe experiment.' });
    }
    const enable = {};
    if (type === 'iframe-enable') this.#enabling.set(id!, enable);
    if (type === 'iframe-disable') this.#enabling.delete(id!);
    const lease = this.#installed.get(id!);
    const replaced = (): boolean => this.#installed.get(id!) !== lease;
    return (async () => {
      const tab = iframeTab(await this.deps.tab(id!), this.deps.origin);
      if (tab?.origin !== origin || (tab.hosted ? !(typeof sender.frameId === 'number' && sender.frameId > 0) : sender.frameId !== 0))
        return { error: 'Not in the Switchboard tab.' };
      if (type === 'iframe-disable') {
        // A newer enable sets #enabling again and decides; an enable already past its guard is removed here after it installs.
        await this.#run(async () => { if (!this.#enabling.has(id!)) await this.#remove(id!); });
        return { ok: true as const };
      }
      const enabled = await this.#enabled(origin).catch(() => undefined);
      return this.#run(async () => {
        if (type === 'iframe-enable' && this.#enabling.get(id!) !== enable) return { error: 'A later request replaced this one.' };
        const stale = replaced();
        const refuse = async (error: string) => {
          if (!stale) await this.#remove(id!);
          return { error };
        };
        if (enabled === undefined) return refuse('Switchboard did not answer. Check that the hub is running, then retry.');
        if (!enabled) return refuse('The iframe experiment is off or this browser is signed out of Switchboard.');
        // The page may navigate while its sign-in is checked.
        const current = iframeTab(await this.deps.tab(id!), this.deps.origin);
        if (current?.origin !== origin || current.hosted !== tab.hosted) return refuse('The Switchboard tab navigated away.');
        const leases = await this.deps.leases();
        if (type === 'iframe-launch' || type === 'iframe-check') return { ok: true as const };
        if (!tab.hosted) { await this.#remove(id!); return { ok: true as const }; }
        const urls = (message as { urls?: unknown }).urls;
        if (!Array.isArray(urls) || !urls.every((url) => frameUrl(url, origin))) return { error: 'Invalid website tabs.' };
        const hosts = [...new Set((urls as string[]).map((url) => new URL(url).host))];
        // Browser tab IDs can approach the signed 32-bit limit; allocate independent rule IDs.
        const previous: number[] = leases[String(id)]?.rules ?? [];
        const used = new Set((await this.deps.rules()).map((rule) => rule.id).filter((ruleId) => !previous.includes(ruleId)));
        const ids: number[] = [];
        const workers = hosts.filter((host) => IFRAME_WORKER_HOSTS.includes(host));
        for (let i = 0, next = 1; i <= hosts.length + workers.length; i++) { while (used.has(next)) next++; ids.push(next); used.add(next++); }
        await this.deps.update(previous, [
          ...hosts.map((host, i) => iframeRule(id!, host, ids[i]!)),
          ...workers.map((host, i) => iframeWorkerRule(host, ids[hosts.length + i]!)),
          iframePageRule(id!, origin, ids[hosts.length + workers.length]!),
        ]);
        leases[String(id)] = { origin, until: this.deps.now() + IFRAME_LEASE_MS, rules: ids };
        try {
          await this.deps.save(leases);
        } catch (error) {
          await this.deps.update(ids, []);
          throw error;
        }
        this.#installed.set(id!, enable);
        return { ok: true as const };
      });
    })().catch(() => ({ error: 'Could not install iframe rules. Use Chrome/Edge 145 or later and reload the experimental extension.' }));
  }
  /** For a closed tab: its pending enable installs nothing. */
  remove(id: number): Promise<void> {
    this.#enabling.delete(id);
    return this.#run(() => this.#remove(id));
  }
  navigated(id: number): Promise<void> {
    return this.#run(async () => {
      const lease = (await this.deps.leases())[String(id)];
      if (lease !== undefined && iframeTab(await this.deps.tab(id), this.deps.origin)?.origin !== lease.origin) await this.#remove(id);
    });
  }
  async #remove(id: number): Promise<void> {
    const leases = await this.deps.leases();
    await this.deps.update(leases[String(id)]?.rules ?? [], []);
    delete leases[String(id)];
    await this.deps.save(leases);
    this.#installed.delete(id);
  }
  /**
   * Removes expired, closed, navigated and incomplete leases and orphaned rules at once, then rechecks sign-in and setting for the rest outside
   * the queue and removes each lease whose check fails, unless an enable replaced it during the check.
   */
  async sweep(): Promise<void> {
    const checked = await this.#run(async () => {
      const leases = await this.deps.leases();
      const keepIds = new Set<number>();
      const rules = await this.deps.rules();
      for (const [key, lease] of Object.entries(leases)) {
        const id = Number(key);
        let keep = false;
        try {
          const tab = iframeTab(await this.deps.tab(id), this.deps.origin);
          keep =
            Number.isSafeInteger(id) && id >= 0 && lease.rules !== undefined && lease.rules.length > 0 && lease.rules.every((ruleId) => rules.some((rule) => rule.id === ruleId)) &&
            lease.until > this.deps.now() &&
            tab?.hosted === true && tab.origin === lease.origin;
        } catch {
          /* A failed check removes the exception. */
        }
        if (keep) for (const ruleId of lease.rules!) keepIds.add(ruleId);
        else { delete leases[key]; this.#installed.delete(id); }
      }
      await this.deps.update(rules.filter((rule) => !keepIds.has(rule.id)).map((rule) => rule.id), []);
      await this.deps.save(leases);
      return Object.entries(leases).map(([key, lease]) => ({ id: Number(key), origin: lease.origin, installed: this.#installed.get(Number(key)) }));
    });
    const refused = (await Promise.all(checked.map(async (one) => (await this.#enabled(one.origin).catch(() => false)) ? [] : [one]))).flat();
    if (refused.length === 0) return;
    await this.#run(async () => {
      for (const { id, installed } of refused) if (this.#installed.get(id) === installed) await this.#remove(id);
    });
  }
}
