import { CHANGES, DIFF, FILE, FILE_RAW, MARK_VIEWED, SEARCH, STACK, TREE } from '@switchboard/protocol/changeRoutes';
import { handleFileRoute, handleRoute } from '../routes/routeHandler.js';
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
    handleRoute(CHANGES, async ({ from, to }, { key }) => changes.changes(key, from ?? null, to ?? null)),
    handleRoute(DIFF, async ({ path, sides, from, to, ws }, { key }) => changes.diff(key, path, sides ?? null, from ?? null, to ?? null, ws ?? null)),
    handleRoute(FILE, async ({ path, side, from, to }, { key }) => changes.file(key, path, side, from ?? null, to ?? null)),
    handleFileRoute(FILE_RAW, async ({ path, side, from, to }, { key }) => changes.fileRaw(key, path, side, from ?? null, to ?? null)),
    handleRoute(STACK, async ({ refresh }, { key }) => stack.stack(key, refresh ?? null)),
    handleRoute(TREE, async ({ dir }, { key }) => tree.tree(key, dir ?? null)),
    handleRoute(SEARCH, async (input, { key }) => tree.search(key, new URLSearchParams(Object.entries(input).filter((entry): entry is [string, string] => entry[1] !== undefined)))),
    handleRoute(MARK_VIEWED, async (input, { key }) => changes.viewedCommand({ ...input, pageKey: key })),
  ];
}
