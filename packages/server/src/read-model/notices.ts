import type { PageStateQueries } from '@switchboard/core/db/pageState';
import type { Snapshot } from './snapshot.js';
import type { HeldSession } from '@switchboard/shared/routes/controlRoutes';
import { isClientTerminal } from '../sessions/held.js';
import { errorNotices, setupNotices } from './rows.js';

/**
 * The list header's notices (architecture.md § Web page, List header): one list the server sends every page, each notice by a stable ID, with the
 * dismissals kept here, so a × applies on every device and outlives a reload; and one-time notices, which go to the pages open as a toast.
 */

/** What a notice's button does; `settings` and `holder-restart` work on this computer's page only (architecture.md § Remote access). */
export type NoticeAction =
  | { kind: 'settings' | 'held' | 'poll'; label: string }
  | { kind: 'holder-restart'; label: string; confirm: { question: string; detail: string; action: string } };

/**
 * A notice as the read model builds it: `action` asks the operator to act, `transient` is a state that ends by itself. `dismiss` says
 * whether × dismisses it, and where the dismissal is kept: `kept` in the store, for a notice whose cause outlives a server restart, `memory` for one
 * that ends with the server, null for an error, which clears only when fixed.
 */
export interface Notice {
  id: string;
  class: 'action' | 'transient';
  text: string;
  dismiss: 'kept' | 'memory' | null;
  action?: NoticeAction;
}

/** A notice as the page gets it: `at` is when this server first showed it. */
export interface PageNotice {
  id: string;
  class: 'action' | 'transient';
  text: string;
  at: number;
  dismissible: boolean;
  action?: NoticeAction;
}

/** A one-time notice, sent as the `notice` event and shown as a toast; never part of the header. */
export interface InfoNotice {
  id: string;
  text: string;
  at: number;
}

/** How long after it a one-time notice still goes to a page that opens. */
export const INFO_SHOWN_MS = 120_000;
/** How many kept dismissals the store holds, the newest; an older one's notice shows again if it comes back. */
export const DISMISSALS_KEPT = 50;
/** The `pagePrefs` entry that keeps the dismissals that outlive a server restart. */
export const DISMISSED_PREF = 'dismissedNotices';

export interface NoticesDeps {
  now(): number;
  /** The kept dismissals, newest last. */
  load(): string[];
  save(ids: string[]): void;
  /** The open pages' keys. */
  pages(): string[];
  /** The sign-in a page key's stream was opened with; null once it closed. */
  signIn(key: string): string | null;
  send(key: string, notice: InfoNotice): void;
}

export class Notices {
  readonly #deps: NoticesDeps;
  /** When each notice shown now first showed. */
  readonly #since = new Map<string, number>();
  readonly #dismissed = new Set<string>();
  #kept: string[];
  /** The one-time notices of the last `INFO_SHOWN_MS`, with the sign-ins each went to. */
  #recent: Array<{ notice: InfoNotice; to: Set<string> }> = [];
  readonly #announced = new Set<string>();

  constructor(deps: NoticesDeps) {
    this.#deps = deps;
    this.#kept = deps.load().filter((id) => typeof id === 'string');
  }

  /**
   * Notes the notices there now, so each keeps when it first showed and one that goes and comes back counts from its return; the server calls it on
   * each built view, whether or not a page is open.
   */
  observe(notices: readonly Notice[]): void {
    const now = this.#deps.now();
    const ids = new Set(notices.map((one) => one.id));

    for (const id of [...this.#since.keys()]) {
      if (!ids.has(id)) {
        this.#since.delete(id);
      }
    }

    for (const one of notices) {
      if (!this.#since.has(one.id)) {
        this.#since.set(one.id, now);
      }
    }
  }

  /** The page's notices: each not dismissed, with when it first showed, oldest first. */
  header(notices: readonly Notice[]): PageNotice[] {
    this.observe(notices);

    return notices
      .filter((one) => !this.#isDismissed(one.id))
      .map((one) => ({ id: one.id, class: one.class, text: one.text, at: this.#since.get(one.id)!, dismissible: one.dismiss !== null, ...(one.action === undefined ? {} : { action: one.action }) }))
      .sort((a, b) => a.at - b.at);
  }

  /**
   * `page-notice-dismiss`: dismisses the notice `id` among `notices`, the ones shown now, or with null every dismissible one shown; returns why
   * not, or null.
   */
  dismiss(notices: readonly Notice[], id: string | null): string | null {
    const shown = notices.filter((one) => !this.#isDismissed(one.id));

    if (id === null) {
      const dismissible = shown.filter((one) => one.dismiss !== null);

      if (dismissible.length === 0) {
        return 'No notice can be dismissed.';
      }

      dismissible.forEach((one) => this.#dismiss(one));
      return null;
    }

    const notice = shown.find((one) => one.id === id);

    if (notice === undefined) {
      return 'That notice is gone.';
    }

    if (notice.dismiss === null) {
      return 'This notice clears once its cause is fixed, so it cannot be dismissed.';
    }

    this.#dismiss(notice);
    return null;
  }

  /** Sends each one-time notice not sent before to every open page, and keeps it for pages that open within `INFO_SHOWN_MS` of its time. */
  announce(info: readonly InfoNotice[]): void {
    this.#prune();

    for (const notice of info) {
      if (this.#announced.has(notice.id)) {
        continue;
      }

      this.#announced.add(notice.id);

      if (this.#deps.now() - notice.at >= INFO_SHOWN_MS) {
        continue;
      }

      const entry = { notice, to: new Set<string>() };

      this.#recent.push(entry);

      // Every page open now gets it, two tabs of one sign-in included; their sign-ins keep it from a later reload. A key with no sign-in has closed.
      for (const key of this.#deps.pages()) {
        const to = this.#deps.signIn(key);

        if (to !== null) {
          entry.to.add(to);
          this.#deps.send(key, notice);
        }
      }
    }
  }

  /** A page opened: it gets each recent one-time notice its sign-in has not had, so a reload never shows one again. */
  pageOpened(key: string): void {
    this.#prune();
    this.#recent.forEach((entry) => this.#deliver(entry, key));
  }

  #deliver(entry: { notice: InfoNotice; to: Set<string> }, key: string): void {
    const to = this.#deps.signIn(key);

    if (to !== null && !entry.to.has(to)) {
      entry.to.add(to);
      this.#deps.send(key, entry.notice);
    }
  }

  #prune(): void {
    const now = this.#deps.now();

    this.#recent = this.#recent.filter((entry) => now - entry.notice.at < INFO_SHOWN_MS);
  }

  #isDismissed(id: string): boolean {
    return this.#dismissed.has(id) || this.#kept.includes(id);
  }

  #dismiss(notice: Notice): void {
    if (notice.dismiss === 'kept') {
      this.#kept = [...this.#kept.filter((one) => one !== notice.id), notice.id].slice(-DISMISSALS_KEPT);
      this.#deps.save(this.#kept);
    } else {
      this.#dismissed.add(notice.id);
    }
  }
}

/** Where the kept dismissals live: a web page choice in the store's page state, as a JSON array; anything else there reads as none. */
export function keptDismissals(store: Pick<PageStateQueries, 'pagePref' | 'setPagePref'>): Pick<NoticesDeps, 'load' | 'save'> {
  return {
    load: () => {
      try {
        const kept = JSON.parse(store.pagePref(DISMISSED_PREF) ?? '[]') as unknown;

        return Array.isArray(kept) ? kept.filter((one): one is string => typeof one === 'string') : [];
      } catch {
        return [];
      }
    },
    save: (ids) => store.setPagePref(DISMISSED_PREF, JSON.stringify(ids)),
  };
}

/** A short, stable hash of `text`, for a notice ID that changes with what it counts (FNV-1a, 32 bits). */
export function noticeHash(text: string): string {
  let hash = 0x811c9dc5;

  for (let index = 0; index < text.length; index++) {
    hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193) >>> 0;
  }

  return hash.toString(36);
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** The bell's notices and one-time notices the snapshot holds (architecture.md § Web page, List header). */
export function noticesOf(snapshot: Snapshot): { notices: Notice[]; info: InfoNotice[] } {
  const holder = holderNotices(snapshot);

  return { notices: [...errorNotices(snapshot), ...setupNotices(snapshot), ...orphanNotices(snapshot.held ?? []), ...holder.notices], info: holder.info };
}

/**
 * The holder's notices (architecture.md § Restarting the holder). The sessions a restart resumes are the live held ones whose session the
 * store holds active; one that is starting, running or waiting is in a turn, which the restart interrupts, so the confirmation names it. Out
 * of date is dismissed until the next install, since its ID names the installed build; a restart that went well is a one-time notice, and one
 * that failed stays until dismissed or the server restarts.
 */
export function holderNotices(snapshot: Pick<Snapshot, 'holder' | 'held' | 'workItems'>): { notices: Notice[]; info: InfoNotice[] } {
  const holder = snapshot.holder;
  const notices: Notice[] = [];
  const info: InfoNotice[] = [];

  if (holder === undefined) {
    return { notices, info };
  }

  const restart = holder.restart;

  if (restart?.state === 'running') {
    notices.push({ id: 'holder-restarting', class: 'transient', text: 'Restarting held sessions on the installed build…', dismiss: null });
  } else if (holder.older) {
    // A client terminal, such as a Console terminal, ends without its session, which the restart neither stops nor resumes.
    const live = (snapshot.held ?? []).filter((one) => one.exitedAt === null && !isClientTerminal(one));
    const clients = (snapshot.held ?? []).filter((one) => one.exitedAt === null && isClientTerminal(one)).length;
    const sessionOf = (id: string) => snapshot.workItems.flatMap((item) => item.sessions.map((session) => ({ item, session }))).find((entry) => entry.session.id === id);
    const resumed = live.filter((one) => !one.orphan && (sessionOf(one.session)?.session.state ?? 'ended') !== 'ended');
    const busy = resumed.filter((one) => ['starting', 'running', 'waiting'].includes(sessionOf(one.session)!.session.state));
    const others = live.length - resumed.length;
    const name = (one: HeldSession) => {
      const title = sessionOf(one.session)!.item.ticket.title;

      return one.key === null ? title : `${title} (${one.key})`;
    };
    const parts = [
      live.length === 0 && clients === 0 ? 'No held session is running.' : '',
      resumed.length === 0 ? '' : `Restarting stops ${resumed.length === 1 ? 'the held session' : `the ${resumed.length} held sessions`} and resumes ${resumed.length === 1 ? 'it' : 'them'} on the installed build.`,
      busy.length === 0 ? '' : `${busy.length === 1 ? 'This session is' : 'These sessions are'} not idle, so the restart interrupts ${busy.length === 1 ? 'its turn' : 'their turns'}: ${busy.map(name).join(', ')}.`,
      others === 0 ? '' : `${plural(others, resumed.length === 0 ? 'held session' : 'other held session', resumed.length === 0 ? 'held sessions' : 'other held sessions')} ${others === 1 ? 'ends and is' : 'end and are'} not resumed.`,
      clients === 0 ? '' : `${plural(clients, 'Console terminal ends', 'Console terminals end')}; ${clients === 1 ? 'its session keeps' : 'their sessions keep'} running.`,
    ];

    notices.push({
      id: `holder-older:${holder.installed ?? ''}`,
      class: 'action',
      text: `Switchboard runs held sessions on an older build. Restart to update${resumed.length === 0 ? '' : resumed.length === 1 ? '; the session stops and resumes' : `; the ${resumed.length} sessions stop and resume`}.`,
      dismiss: 'kept',
      action: { kind: 'holder-restart', label: 'Restart and resume', confirm: { question: 'Restart held sessions on the installed build?', detail: parts.filter((part) => part !== '').join(' '), action: 'Restart and resume' } },
    });
  }

  if (restart?.state === 'done') {
    const resumed = plural(restart.resumed, 'session', 'sessions');
    const failed = restart.failed.length === 0 ? '' : ` ${plural(restart.failed.length, 'session', 'sessions')} did not resume: ${restart.failed.map((one) => `${one.key ?? one.session}: ${one.error}`).join(' ')}`;
    const text =
      restart.error === null
        ? `Held sessions restarted${restart.resumed === 0 ? '' : ` and ${resumed} resumed`}.`
        : `Held sessions did not restart: ${restart.error}${restart.resumed === 0 ? '' : ` ${resumed} resumed.`}`;

    if (restart.error === null && restart.failed.length === 0) {
      info.push({ id: `holder-restarted:${restart.at}`, text, at: restart.at });
    } else {
      notices.push({ id: `holder-result:${restart.at}`, class: 'action', text: `${text}${failed}`, dismiss: 'memory' });
    }
  }

  return { notices, info };
}

/** Held sessions without a work item, with Review; a dismissal lasts until the set of them changes, since the ID names it. */
function orphanNotices(held: HeldSession[]): Notice[] {
  const orphans = held.filter((one) => one.orphan).map((one) => one.session).sort();

  return orphans.length === 0
    ? []
    : [{ id: `orphans:${noticeHash(orphans.join(' '))}`, class: 'action', text: `${plural(orphans.length, 'held session', 'held sessions')} without a work item.`, dismiss: 'kept', action: { kind: 'held', label: 'Review' } }];
}
