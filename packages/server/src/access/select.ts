// The `select` route: a page shows a work item, or an earlier session of it (architecture.md § Window scope).
import { SELECT } from '@switchboard/shared/routes/selectionRoutes';
import type { Select } from '@switchboard/shared/routes/selectionRoutes';
import { handleRoute } from '../routes/routeHandler.js';
import type { ReplyTo, RouteHandler } from '../routes/routeHandler.js';
import { GONE_ITEM, pageClosed } from './pageScopes.js';
import type { PageScopes } from './pageScopes.js';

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
