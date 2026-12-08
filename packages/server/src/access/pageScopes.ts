import { randomBytes } from 'node:crypto';
import type { Session, WorkItem } from '@switchboard/core';
import { REFUSAL } from '@switchboard/core/route';
import type { RefusalCode } from '@switchboard/core/route';
import { SELECT } from '@switchboard/core/selectionRoutes';
import type { Select } from '@switchboard/core/selectionRoutes';
import { handleRoute } from '../routes/routeHandler.js';
import type { ReplyTo, RouteHandler } from '../routes/routeHandler.js';
import { windowFolders } from './workspaces.js';
import type { Snapshot } from '../read-model/snapshot.js';

/** Why the server refuses a page key that no connected page holds, as after the page's stream ended or the server restarted (403). */
export const PAGE_GONE = "This page's connection to the server ended, so that was not done. Try again once it reconnects, or reload the page.";
/** Why the server refuses a request about a work item or session from a connected page that has none open (403). */
export const NOTHING_OPEN = 'This page has no work item open, so that was not done. Open one and try again.';
/** Why the server refuses a request about a work item, session or message outside what the page shows, as after it opened another (403). */
export const NOT_SHOWN = 'This page now shows another work item or session, so that was not done. Check what it shows and try again.';
/** Why the server refuses to select a work item it does not have, as after it was deleted, or a session that is not that work item's (403). */
export const GONE_ITEM = 'Switchboard has no such work item, or that session is not one of its sessions.';
/** Why the server refuses to mark seen a reply or status that is not in the session the page shows (403). */
export const NOT_IN_SESSION = 'That reply or status is not in the session this page shows.';
/** Why the server refuses a page key that another browser sign-in or origin holds (403). */
export const OTHER_SIGN_IN = "This page's connection belongs to another sign-in or address. Reload the page.";

/** The 403 for a page whose connection ended. */
export function pageClosed(): { status: 403; body: { error: string; code: RefusalCode } } {
  return { status: 403, body: { error: PAGE_GONE, code: REFUSAL.pageClosed } };
}

/**
 * The 403 for a request outside a page's scope (architecture.md § Window scope), saying which of the scope rule's facts failed: the key is no
 * connected page's (`known` false), the page has no work item open (`scope` null), or the request names something the page does not show.
 */
export function outOfScope(known: boolean, scope: PageScope | null): { status: 403; body: { error: string; code: RefusalCode } } {
  return !known ? pageClosed() : { status: 403, body: { error: scope === null ? NOTHING_OPEN : NOT_SHOWN, code: REFUSAL.outOfScope } };
}

const CONVERSATION_CHANGED = "You switched to another session, so that was not done. Try again.";

/** The 409 for a command or read for a scope generation that is no longer the page's, as after it opened another conversation. */
export function scopeChanged(): { status: 409; body: { error: string; code: RefusalCode } } {
  return { status: 409, body: { error: CONVERSATION_CHANGED, code: REFUSAL.scopeChanged } };
}

/** Why the page cannot talk to or change an earlier session of its work item, which it shows read-only (architecture.md § Web page). */
export const EARLIER_SESSION = 'This is an earlier session of the work item, shown read-only.';

/**
 * Why a command is refused: a session outside the window's scope, a scope generation that is no longer the window's, or, unless it is one an
 * earlier session takes (`earlierTakes`: the reads, and the Console's keys), a command for an earlier session the page shows.
 */
export function refusal(page: { known: boolean; scope: PageScope | null }, scopeGen: number, sessionId: string | null, earlierTakes = false): { status: 403 | 409; body: { error: string; code?: RefusalCode } } | null {
  const { scope } = page;

  if (!page.known || scope === null || (sessionId !== null && scope.sessionId !== sessionId)) {
    return outOfScope(page.known, scope);
  }

  if (scope.scopeGen !== scopeGen) {
    return scopeChanged();
  }

  return sessionId !== null && !earlierTakes && scope.earlier === true ? { status: 409, body: { error: EARLIER_SESSION } } : null;
}

/** What a web page may see: its selected work item and session (architecture.md § Window scope). */
export interface PageScope {
  /** The web page, bound to the work item it selected (architecture.md § Web page). */
  kind: 'page';
  /** The page key, which every conversation route names. */
  key: string;
  /** The folder the selected work item's window works in, where its sessions run; null before it is known. */
  folder: string | null;
  /** The selected work item's ticket title. */
  title: string;
  /** Rises each time the page's selected conversation or its current session changes, so a command for the earlier one is refused. */
  scopeGen: number;
  /** The selected conversation's work item. */
  workItemId: number | null;
  /** The selected conversation's current session's folder, or the checkout before its first. */
  cwd: string | null;
  /** The session the page shows: the current session, or an earlier session of the work item that the page chose (`earlier`); null before its first. */
  sessionId: string | null;
  /** The page shows an earlier session of its work item, read-only (architecture.md § Web page); left out for the current session. */
  earlier?: true;
}

export interface PageScopesDeps {
  store: {
    workItem(id: number): Pick<WorkItem, 'id' | 'ticketId' | 'status'> | null;
    ticket(id: number): { title: string; repoRoot: string } | null;
    sessionsFor(workItemId: number): Array<Pick<Session, 'id' | 'cwd'>>;
  };
  newKey?(): string;
}

interface Page {
  key: string;
  title: string;
  folder: string | null;
  scopeGen: number;
  selected: number | null;
  sessionId: string | null;
  /** An earlier session of the selected work item the page shows instead of the current one; null shows the current one. */
  pinned: string | null;
  cwd: string | null;
  /** The sign-in the page's stream was opened with, which holds the key for its operations; null on this computer without one. */
  signIn: string | null;
}

/**
 * The scope rule (architecture.md § Window scope): each web page's conversation stream gets a page key, bound to nothing until it selects a work
 * item, and then to that work item. Never kept in the store, so a reload starts unbound.
 */
export class PageScopes {
  readonly #pages = new Map<string, Page>();
  /** The latest snapshot, which a page's `select` reads its work item's window from. */
  #snapshot: Snapshot | null = null;

  constructor(private readonly deps: PageScopesDeps) {}

  /** Registers a web page's conversation stream, opened with `signIn`, and returns its page key (architecture.md § Web page). */
  openPage(signIn: string | null = null): string {
    const key = this.deps.newKey?.() ?? randomBytes(24).toString('hex');

    this.#pages.set(key, { key, title: '', folder: null, scopeGen: 0, selected: null, sessionId: null, pinned: null, cwd: null, signIn });
    return key;
  }

  /** Who holds a page key for its operations: the sign-in its stream was opened with, or null once its stream closed. */
  signInOf(key: string): string | null {
    return this.#pages.get(key)?.signIn ?? null;
  }

  /** Whether the key is a connected web page's. */
  isPage(key: string): boolean {
    return this.#pages.has(key);
  }

  close(key: string): void {
    this.#pages.delete(key);
  }

  keys(): string[] {
    return [...this.#pages.keys()];
  }

  /** Binds every page again in a new snapshot; returns the keys whose selected conversation or its current session changed. */
  update(snapshot: Snapshot): string[] {
    this.#snapshot = snapshot;

    return [...this.#pages.values()].filter((page) => this.#bind(page)).map((page) => page.key);
  }

  /** A page's selected work item again: its title, folder and current session; true when its selection or session changed. */
  #bind(page: Page): boolean {
    const before = { selected: page.selected, sessionId: page.sessionId };

    if (page.selected !== null && this.deps.store.workItem(page.selected) === null) {
      page.selected = null;
    }

    this.#place(page);
    this.#follow(page);

    const changed = page.selected !== before.selected || page.sessionId !== before.sessionId;

    if (changed) {
      page.scopeGen++;
    }

    return changed;
  }

  /** A page's work item's title and the folder its window works in. */
  #place(page: Page): void {
    const id = page.selected;

    if (id === null) {
      return;
    }

    const item = this.deps.store.workItem(id);
    const ticket = item === null ? null : this.deps.store.ticket(item.ticketId);
    const shown = this.#snapshot?.workItems.find((one) => one.id === id);

    page.title = ticket?.title ?? page.title;
    // A ticket with no root of its own, as a GitHub issue's, stores ''; it has no folder until a session or worktree gives one.
    page.folder = (shown === undefined ? null : (windowFolders(shown)?.[0] ?? null)) ?? (ticket?.repoRoot || null);
  }

  /**
   * The selected conversation's current session and its folder, else the checkout; the earlier session the page pinned while that is still an
   * earlier session of the selected work item. The folder stays the current session's, so the work item's artifacts and changes stay its own
   * while an earlier session shows, such as a setup session that ran in the repository's root.
   */
  #follow(page: Page): void {
    const sessions = page.selected === null ? [] : this.deps.store.sessionsFor(page.selected);
    const latest = sessions.at(-1);
    const pinned = page.pinned === null ? undefined : sessions.find((one) => one.id === page.pinned && one !== latest);
    const shown = pinned ?? latest;

    page.pinned = pinned?.id ?? null;
    page.sessionId = shown?.id ?? null;
    page.cwd = page.selected === null ? null : (latest?.cwd ?? page.folder);
  }

  /** The page's scope, or null for an unknown key or a page with no selection. */
  scope(key: string): PageScope | null {
    const page = this.#pages.get(key);

    return page === undefined || page.selected === null
      ? null
      : { kind: 'page', key, folder: page.folder, title: page.title, scopeGen: page.scopeGen, workItemId: page.selected, cwd: page.cwd, sessionId: page.sessionId, ...(page.pinned === null ? {} : { earlier: true as const }) };
  }

  /** Whether the key names a connected page. */
  has(key: string): boolean {
    return this.#pages.has(key);
  }

  /** Whether the page has selected this work item. */
  holds(key: string, workItemId: number): boolean {
    const page = this.#pages.get(key);

    return page !== undefined && page.selected === workItemId && this.deps.store.workItem(workItemId) !== null;
  }

  /**
   * Selects any work item the store knows (architecture.md § Web page), raising the page's `scopeGen`; the scope rule then holds it to that work
   * item. `sessionId` names one of the work item's sessions, an earlier one to show it read-only or the current one. False for an unknown
   * key, work item or session.
   */
  select(key: string, workItemId: number, sessionId: string | null = null): boolean {
    const page = this.#pages.get(key);

    if (page === undefined || this.deps.store.workItem(workItemId) === null || (sessionId !== null && !this.deps.store.sessionsFor(workItemId).some((one) => one.id === sessionId))) {
      return false;
    }

    page.selected = workItemId;
    page.pinned = sessionId;
    this.#place(page);
    this.#follow(page);
    page.scopeGen++;
    return true;
  }

  /** The keys of connected pages whose selected conversation's shown session is this one. */
  showing(sessionId: string): string[] {
    return [...this.#pages.values()].filter((page) => page.selected !== null && page.sessionId === sessionId).map((page) => page.key);
  }

  /** The keys of connected pages that selected the work item. */
  listing(workItemId: number, except: string | null = null): string[] {
    return [...this.#pages.keys()].filter((key) => key !== except && this.holds(key, workItemId));
  }
}

/**
 * `select` (architecture.md § Window scope): selects a work item on the page, raising its `scopeGen`, and tells `scopesChanged`, which sends the
 * page `scope` and a fresh `hello`. `sessionId` names one of the work item's sessions, an earlier one to show read-only (architecture.md § Web
 * page). 403 for an unknown key or work item, or a session that is not the work item's. Not refused for a stale `scopeGen`, since it names its
 * whole target.
 */
export function selectWorkItem(scopes: PageScopes, scopesChanged: (keys: string[]) => void, pageKey: string, { workItemId, sessionId }: Select): ReplyTo<typeof SELECT> {
  if (!scopes.select(pageKey, workItemId, sessionId ?? null)) {
    // A work item or session that is gone is this route's own refusal, not a scope one: `select` names its whole target, so it carries no code.
    return { status: 403, body: scopes.isPage(pageKey) ? { error: GONE_ITEM } : pageClosed().body };
  }

  scopesChanged([pageKey]);

  return { status: 200, body: { scopeGen: scopes.scope(pageKey)?.scopeGen ?? null } };
}

/** The `select` route, for the page that owns the key. */
export function selectRoute(scopes: PageScopes, scopesChanged: (keys: string[]) => void): RouteHandler {
  return handleRoute(SELECT, async (input, { key }) => selectWorkItem(scopes, scopesChanged, key, input));
}
