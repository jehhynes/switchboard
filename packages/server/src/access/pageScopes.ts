import { shownTitle } from '@volant/domain/model';
import { randomBytes } from 'node:crypto';
import { statSync } from 'node:fs';
import type { Session, WorkItem } from '@volant/domain/model';
import { REFUSAL } from '@volant/shared/routes/route';
import type { RefusalCode } from '@volant/shared/routes/route';
import { windowFolders } from './workspaces.js';
import type { Snapshot } from '../read-model/snapshot.js';

/** Why the server refuses a page key that no connected page holds, as after the page's stream ended or the server restarted (403). */
export const PAGE_GONE = "This page's connection to the server ended, so that was not done. Try again once it reconnects, or reload the page.";
/** Why the server refuses a request about a work item or session from a connected page that has none open (403). */
export const NOTHING_OPEN = 'This page has no work item open, so that was not done. Open one and try again.';
/** Why the server refuses a request about a work item, session or message outside what the page shows, as after it opened another (403). */
export const NOT_SHOWN = 'This page now shows another work item or session, so that was not done. Check what it shows and try again.';
/** Why the server refuses to select a work item it does not have, as after it was deleted, or a session that is not that work item's (403). */
export const GONE_ITEM = 'Volant Code has no such work item, or that session is not one of its sessions.';
/** Why the server refuses to mark seen a reply or status that is not in the session the page shows (403). */
export const NOT_IN_SESSION = 'That reply or status is not in the session this page shows.';
/** Why the server refuses a page key that another browser sign-in or origin holds (403). */
export const OTHER_SIGN_IN = "This page's connection belongs to another sign-in or address. Reload the page.";

/** The 403 for a page whose connection ended. */
export function pageClosed(): { status: 403; body: { error: string; code: RefusalCode } } {
  return { status: 403, body: { error: PAGE_GONE, code: REFUSAL.pageClosed } };
}

/**
 * The 403 for a request outside a page's scope, saying which of the scope rule's facts failed: the key is no
 * connected page's (`known` false), the page has no work item open (`scope` null), or the request names something the page does not show.
 */
function outOfScope(known: boolean, scope: PageScope | null): ScopeRefusal {
  return !known ? pageClosed() : { status: 403, body: { error: scope === null ? NOTHING_OPEN : NOT_SHOWN, code: REFUSAL.outOfScope } };
}

const CONVERSATION_CHANGED = "You switched to another session, so that was not done. Try again.";

/** The 409 for a command or read for a scope generation that is no longer the page's, as after it opened another conversation. */
export function scopeChanged(): ScopeRefusal {
  return { status: 409, body: { error: CONVERSATION_CHANGED, code: REFUSAL.scopeChanged } };
}

/** Why the page cannot talk to or change an earlier session of its work item, which it shows read-only. */
export const EARLIER_SESSION = 'This is an earlier session of the work item, shown read-only.';
/** Why a `session` route that names no session is refused while the page's work item has none yet (409). */
const NO_SESSION = 'No session has started yet.';

/** Why the router refuses a scoped route: the page's scope does not hold what the route acts on. */
export type ScopeRefusal = { status: 403 | 409; body: { error: string; code?: RefusalCode } };

/** What a `work-item` or `session` route's input names of its scope, each checked against the page's scope when present. */
export interface ScopeIds {
  /** The scope generation the page showed; an upload's query gives it as digits. */
  scopeGen?: number | string;
  workItemId?: number;
  sessionId?: string | null;
}

/** The page's selected work item, as the router checked it for a `work-item` route. */
export interface WorkItemScope extends PageScope {
  workItemId: number;
  /**
   * Why the scope no longer holds after an await, or null. A route that names a session is checked again in full, so a page that moved is
   * refused 403; any other gets 409 once the page's work item or folder, for a `session` route or with `session` the session it shows, or the
   * scope generation it named, changed.
   */
  recheck(session?: boolean): ScopeRefusal | null;
  /** The same work item's scope now, as after its first session started in another folder; 409 once the page shows another work item. */
  follow(): ScopeRefusal | WorkItemScope;
}

/** The current session of the page's selected work item, as the router checked it for a `session` route. */
export interface SessionScope extends WorkItemScope {
  sessionId: string;
}

/** The pages' scopes, as the router reads them to check a route. */
export interface ScopeSource {
  isPage(key: string): boolean;
  scope(key: string): PageScope | null;
  /** The session as the store has it now: the work item's current session, an earlier one, or null for none of its sessions. */
  storedSession(workItemId: number, sessionId: string): 'current' | 'earlier' | null;
  /** Whether an earlier session takes a reply: a task session whose view takes messages. */
  repliable?(sessionId: string): boolean;
}

/**
 * Checks a `work-item` or `session` route against the page's scope: 403 for a key no page holds, a page with
 * no work item open, or a work item or session the input names that the page does not show; 409 for a scope generation that is no longer the
 * page's; and for `session`, 409 for a work item with no session yet, and for an earlier session the page shows unless the route takes one
 * (`earlier`: a reply in it, which makes it the work item's session, and what goes with a reply).
 */
export function checkScope(source: ScopeSource, key: string, need: 'session', ids: ScopeIds, earlier?: boolean): ScopeRefusal | SessionScope;
export function checkScope(source: ScopeSource, key: string, need: 'work-item' | 'session', ids: ScopeIds, earlier?: boolean): ScopeRefusal | WorkItemScope;
export function checkScope(source: ScopeSource, key: string, need: 'work-item' | 'session', ids: ScopeIds, earlier = false): ScopeRefusal | WorkItemScope {
  const known = source.isPage(key);
  const page = known ? source.scope(key) : null;
  const scope = page?.workItemId == null ? null : { ...page, workItemId: page.workItemId };
  const named = ids.sessionId ?? null;

  if (scope === null || (named !== null && scope.sessionId !== named) || (ids.workItemId !== undefined && scope.workItemId !== ids.workItemId)) {
    return outOfScope(known, scope);
  }

  if (ids.scopeGen !== undefined && scope.scopeGen !== Number(ids.scopeGen)) {
    return scopeChanged();
  }

  const sessionId = named ?? scope.sessionId;

  if (need === 'session') {
    if (sessionId === null) {
      return { status: 409, body: { error: NO_SESSION } };
    }

    if (scope.earlier === true && !earlier) {
      return { status: 409, body: { error: EARLIER_SESSION } };
    }

    // The store may have a newer session, or none, before the page's scope follows it. An earlier session the page shows may have become current.
    const stored = source.storedSession(scope.workItemId, sessionId);

    if (stored !== (scope.earlier === true ? 'earlier' : 'current') && stored !== 'current') {
      return named !== null ? outOfScope(known, scope) : stored === null ? { status: 409, body: { error: NO_SESSION } } : scopeChanged();
    }

    // An earlier session that takes no reply, such as a setup session, stays read-only for every route.
    if (stored === 'earlier' && source.repliable?.(sessionId) !== true) {
      return { status: 409, body: { error: EARLIER_SESSION } };
    }
  }

  const recheck = (session = false): ScopeRefusal | null => {
    if (named !== null) {
      const again = checkScope(source, key, need, ids, earlier);

      return 'recheck' in again ? null : again;
    }

    const now = source.scope(key);
    const same = now !== null && now.workItemId === scope.workItemId && now.cwd === scope.cwd && now.worktree === scope.worktree && ((need !== 'session' && !session) || now.sessionId === sessionId);

    if (!same || (ids.scopeGen !== undefined && now.scopeGen !== Number(ids.scopeGen))) {
      return scopeChanged();
    }

    // As at entry: the store may have a newer session, or none, before the page's scope follows it.
    const stored = need === 'session' ? source.storedSession(scope.workItemId, sessionId!) : 'current';

    return stored === 'current' || (stored === 'earlier' && scope.earlier === true && earlier && source.repliable?.(sessionId!) === true) ? null : stored === null ? { status: 409, body: { error: NO_SESSION } } : scopeChanged();
  };
  const follow = (): ScopeRefusal | WorkItemScope => {
    const now = checkScope(source, key, 'work-item', {});

    return 'recheck' in now && now.workItemId === scope.workItemId ? now : scopeChanged();
  };

  return { ...scope, sessionId, recheck, follow };
}

/**
 * Runs a read that names no scope generation for the scope the router checked, and once more in the page's scope now when that scope moved
 * while it read but the page still shows the same work item in a folder, as when the work item's first session starts in its worktree. The
 * recheck's refusal (`recheck(session)`) when the scope moved to another work item or no folder, or moved again during the second read. `drop`
 * releases a value that is not answered.
 */
export async function readInScope<T>(scope: WorkItemScope, read: (scope: WorkItemScope) => Promise<T>, { session = false, drop }: { session?: boolean; drop?: (value: T) => void } = {}): Promise<{ scope: WorkItemScope; value: T } | ScopeRefusal> {
  const first = await read(scope);
  const moved = scope.recheck(session);

  if (moved === null) {
    return { scope, value: first };
  }

  drop?.(first);

  const now = scope.follow();

  if (!('recheck' in now)) {
    return now;
  }

  if (now.cwd === null) {
    return moved;
  }

  const again = await read(now);
  const still = now.recheck(session);

  if (still !== null) {
    drop?.(again);
    return still;
  }

  return { scope: now, value: again };
}

/** What a web page may see: its selected work item and session. */
export interface PageScope {
  /** The web page, bound to the work item it selected. */
  kind: 'page';
  /** The page key, which every conversation route names. */
  key: string;
  /** The folder the selected work item's window works in, where its sessions run; null before it is known. */
  folder: string | null;
  /** The selected work item's title (`shownTitle`). */
  title: string;
  /** Rises each time the page's selected conversation or its current session changes, so a command for the earlier one is refused. */
  scopeGen: number;
  /** The selected conversation's work item. */
  workItemId: number | null;
  /** The selected conversation's current session's folder, or the checkout before its first. */
  cwd: string | null;
  /**
   * The work item's ticket's linked worktree, which the Changes and Files tabs read instead of `cwd` ({@link tabsFolder}), since a session can
   * run in a main checkout and link a worktree it made elsewhere. Left out when none is linked or it no longer exists.
   */
  worktree?: string;
  /** The linked worktree, which no longer exists, so the tabs read `cwd`; left out otherwise. */
  worktreeGone?: string;
  /** The session the page shows: the current session, or an earlier session of the work item that the page chose (`earlier`); null before its first. */
  sessionId: string | null;
  /** The page shows an earlier session of its work item, read-only; left out for the current session. */
  earlier?: true;
}

const isFolder = (path: string): boolean => statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;

/** The folder the Changes and Files tabs read:the ticket's linked worktree while it exists, else the current session's folder. */
export function tabsFolder(scope: Pick<PageScope, 'cwd' | 'worktree'>): string | null {
  return scope.worktree ?? scope.cwd;
}

/** A tabs read's error, saying first that the linked worktree no longer exists when the tabs read the session's folder instead. */
export function goneError(scope: Pick<PageScope, 'worktreeGone'>, error: string): string {
  return scope.worktreeGone === undefined ? error : `The linked worktree ${scope.worktreeGone} no longer exists, and the session's folder could not be read: ${error}`;
}

export interface PageScopesDeps {
  store: {
    workItem(id: number): Pick<WorkItem, 'id' | 'ticketId' | 'status' | 'name'> | null;
    ticket(id: number): { title: string; repoRoot: string } | null;
    sessionsFor(workItemId: number): Array<Pick<Session, 'id' | 'cwd'>>;
  };
  newKey?(): string;
  /** Whether an earlier session takes a reply (`ScopeSource.repliable`); none does without it. */
  repliable?(sessionId: string): boolean;
  /** Whether a folder exists; tests replace it. */
  isFolder?(path: string): boolean;
}

interface Page {
  key: string;
  title: string;
  folder: string | null;
  /** The work item's ticket's linked worktree, as the latest snapshot has it; null with none. */
  linked: string | null;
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
 * The scope rule: each web page's conversation stream gets a page key, bound to nothing until it selects a work
 * item, and then to that work item. Never kept in the store, so a reload starts unbound.
 */
export class PageScopes implements ScopeSource {
  readonly #pages = new Map<string, Page>();
  /** The latest snapshot, which a page's `select` reads its work item's window from. */
  #snapshot: Snapshot | null = null;

  constructor(private readonly deps: PageScopesDeps) {}

  /** Registers a web page's conversation stream, opened with `signIn`, and returns its page key. */
  openPage(signIn: string | null = null): string {
    const key = this.deps.newKey?.() ?? randomBytes(24).toString('hex');

    this.#pages.set(key, { key, title: '', folder: null, linked: null, scopeGen: 0, selected: null, sessionId: null, pinned: null, cwd: null, signIn });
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

  /** Binds every page again in a new snapshot; returns the keys whose selected conversation, its current session or its linked worktree changed. */
  update(snapshot: Snapshot): string[] {
    this.#snapshot = snapshot;

    return [...this.#pages.values()].filter((page) => this.#bind(page)).map((page) => page.key);
  }

  /**
   * A page's selected work item again: its title, folders and current session; true when its selection, session, pin or linked worktree
   * changed. Only a new selection, session or pin raises `scopeGen`: a worktree linked mid-session changes what the tabs read, not the conversation.
   */
  #bind(page: Page): boolean {
    const before = { selected: page.selected, sessionId: page.sessionId, pinned: page.pinned, linked: page.linked };

    if (page.selected !== null && this.deps.store.workItem(page.selected) === null) {
      page.selected = null;
    }

    this.#place(page);
    this.#follow(page);

    // An earlier session the page showed that became current, after a reply in it, is no longer pinned.
    const changed = page.selected !== before.selected || page.sessionId !== before.sessionId || page.pinned !== before.pinned;

    if (changed) {
      page.scopeGen++;
    }

    return changed || page.linked !== before.linked;
  }

  /** A page's work item's title, the folder its window works in and its ticket's linked worktree. */
  #place(page: Page): void {
    const id = page.selected;

    if (id === null) {
      page.linked = null;
      return;
    }

    const item = this.deps.store.workItem(id);
    const ticket = item === null ? null : this.deps.store.ticket(item.ticketId);
    const shown = this.#snapshot?.workItems.find((one) => one.id === id);

    page.title = item === null || ticket === null ? page.title : shownTitle(item, ticket);
    // A ticket with no root of its own, as a GitHub issue's, stores ''; it has no folder until a session or worktree gives one.
    page.folder = (shown === undefined ? null : (windowFolders(shown)?.[0] ?? null)) ?? (ticket?.repoRoot || null);
    page.linked = shown?.worktree?.path || null;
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

  /**
   * The page's scope, or null for an unknown key or a page with no selection. Whether the linked worktree exists is checked at each call, so a
   * route's recheck sees one deleted while it read.
   */
  scope(key: string): PageScope | null {
    const page = this.#pages.get(key);

    if (page === undefined || page.selected === null) {
      return null;
    }

    const linked = page.linked;
    const there = linked !== null && (this.deps.isFolder ?? isFolder)(linked);

    return {
      kind: 'page',
      key,
      folder: page.folder,
      title: page.title,
      scopeGen: page.scopeGen,
      workItemId: page.selected,
      cwd: page.cwd,
      ...(linked === null ? {} : there ? { worktree: linked } : { worktreeGone: linked }),
      sessionId: page.sessionId,
      ...(page.pinned === null ? {} : { earlier: true as const }),
    };
  }

  repliable(sessionId: string): boolean {
    return this.deps.repliable?.(sessionId) === true;
  }

  storedSession(workItemId: number, sessionId: string): 'current' | 'earlier' | null {
    const sessions = this.deps.store.sessionsFor(workItemId);

    return sessions.at(-1)?.id === sessionId ? 'current' : sessions.some((one) => one.id === sessionId) ? 'earlier' : null;
  }

  /** Whether the page has selected this work item. */
  holds(key: string, workItemId: number): boolean {
    const page = this.#pages.get(key);

    return page !== undefined && page.selected === workItemId && this.deps.store.workItem(workItemId) !== null;
  }

  /**
   * Selects any work item the store knows, raising the page's `scopeGen`; the scope rule then holds it to that work
   * item. `sessionId` names one of the work item's sessions, an earlier one to show it, which changes nothing until a reply in it, or the current one. False for an unknown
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
