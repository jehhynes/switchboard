// The change routes called by page key through their handlers in `changeRoutes`, as the router calls them once the caller's checks pass: each
// parses its query, then the router checks the page's scope and the handler reads.
import { CHANGES, DIFF, FILE, FILE_RAW, MARK_VIEWED, SEARCH, STACK, TREE } from '@switchboard/shared/routes/changeRoutes';
import type { ViewedTick } from '@switchboard/shared/routes/changeRoutes';
import type { PageScope, ScopeSource } from '../../access/pageScopes.js';
import type { RouteHandler } from '../../routes/routeHandler.js';
import { changeRoutes } from '../changeRoutes.js';
import { PageChanges } from '../changes.js';
import type { PageChangesDeps, Ticked } from '../changes.js';
import { PageStack } from '../stack.js';
import type { PageStackDeps } from '../stack.js';
import { PageTree } from '../tree.js';
import type { PageTreeDeps } from '../tree.js';

/** The pages' scopes as a test gives them. */
export interface Scopes {
  isPage(key: string): boolean;
  scope(key: string): PageScope | null;
}

/** The router's view of the pages' scopes, with every session in the store. */
const sourceOf = (scopes: Scopes): ScopeSource => ({ isPage: (one) => scopes.isPage(one), scope: (one) => scopes.scope(one), storedSession: () => 'current' });

/** The page `key`'s request to `route`, its query's parameters named as the route reads them, an absent or null one left out. */
function caller(handlers: RouteHandler[], scopes: Scopes) {
  return <R>(route: RouteHandler['route'], key: string, query: Record<string, unknown>): Promise<R> => {
    const given = Object.fromEntries(Object.entries(query).filter(([, value]) => value !== undefined && value !== null));

    return handlers.find((one) => one.route === route)!.answer(given, { key, remote: false, scopes: sourceOf(scopes) }) as Promise<R>;
  };
}

type Answer<M extends (...args: never[]) => unknown> = Awaited<ReturnType<M>>;

/** A `PageChanges` whose reads and ticks are called by page key. */
export function keyedChanges(deps: PageChangesDeps & Scopes) {
  const changes = new PageChanges(deps);
  const call = caller(changeRoutes(changes, {} as PageStack, {} as PageTree), deps);

  return {
    changes: (key: string, from?: unknown, to?: unknown) => call<Answer<PageChanges['changes']>>(CHANGES, key, { from, to }),
    diff: (key: string, path: unknown, sides?: unknown, from?: unknown, to?: unknown, ws?: unknown) => call<Answer<PageChanges['diff']>>(DIFF, key, { path, sides, from, to, ws }),
    file: (key: string, path: unknown, side: unknown, from?: unknown, to?: unknown) => call<Answer<PageChanges['file']>>(FILE, key, { path, side, from, to }),
    fileRaw: (key: string, path: unknown, side: unknown, from?: unknown, to?: unknown) => call<Answer<PageChanges['fileRaw']>>(FILE_RAW, key, { path, side, from, to }),
    viewedCommand: ({ pageKey, ...tick }: ViewedTick & { pageKey: string }) => call<Ticked>(MARK_VIEWED, pageKey, tick),
  };
}

/** A `PageTree` whose reads are called by page key. */
export function keyedTree(deps: PageTreeDeps & Scopes) {
  const call = caller(changeRoutes({} as PageChanges, {} as PageStack, new PageTree(deps)), deps);

  return {
    tree: (key: string, dir?: string | null) => call<Answer<PageTree['tree']>>(TREE, key, { dir }),
    search: (key: string, query: URLSearchParams) => call<Answer<PageTree['search']>>(SEARCH, key, Object.fromEntries(query)),
  };
}

/** A `PageStack` whose read is called by page key. */
export function keyedStack(deps: PageStackDeps & Scopes) {
  const call = caller(changeRoutes({} as PageChanges, new PageStack(deps), {} as PageTree), deps);

  return { stack: (key: string, refresh?: unknown) => call<Answer<PageStack['stack']>>(STACK, key, { refresh }) };
}
