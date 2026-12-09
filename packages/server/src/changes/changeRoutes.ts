import { CHANGES, DIFF, FILE, FILE_RAW, MARK_VIEWED, SEARCH, STACK, TREE } from '@switchboard/shared/routes/changeRoutes';
import { handleFileRoute, handleWorkItemRoute } from '../routes/routeHandler.js';
import type { RouteHandler } from '../routes/routeHandler.js';
import type { PageChanges } from './changes.js';
import type { PageStack } from './stack.js';
import type { PageTree } from './tree.js';

/**
 * The Changes and Files tabs' routes, read in the page's shown conversation's worktree (architecture.md § Web page): the changes, a diff and a
 * file, the stacked bases, the tree and its search, and a changed file ticked viewed, or its tick cleared, for every device.
 */
export function changeRoutes(changes: PageChanges, stack: PageStack, tree: PageTree): RouteHandler[] {
  return [
    handleWorkItemRoute(CHANGES, async ({ from, to }, scope) => changes.changes(scope, from ?? null, to ?? null)),
    handleWorkItemRoute(DIFF, async ({ path, sides, from, to, ws }, scope) => changes.diff(scope, path, sides ?? null, from ?? null, to ?? null, ws ?? null)),
    handleWorkItemRoute(FILE, async ({ path, side, from, to }, scope) => changes.file(scope, path, side, from ?? null, to ?? null)),
    handleFileRoute(FILE_RAW, async ({ path, side, from, to }, scope) => changes.fileRaw(scope, path, side, from ?? null, to ?? null)),
    handleWorkItemRoute(STACK, async ({ refresh }, scope) => stack.stack(scope, refresh ?? null)),
    handleWorkItemRoute(TREE, async ({ dir }, scope) => tree.tree(scope, dir ?? null)),
    handleWorkItemRoute(SEARCH, async (input, scope) => tree.search(scope, new URLSearchParams(Object.entries(input).filter((entry): entry is [string, string] => entry[1] !== undefined)))),
    handleWorkItemRoute(MARK_VIEWED, async (input, scope) => changes.viewedCommand(scope, input), {
      before: (input, { key }) => changes.ticked(key, input),
      refused: (why, { key }, { opId }) => changes.remember(key, opId, why),
    }),
  ];
}
