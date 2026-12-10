// The list slice: the list the server sends the page, its groups of rows and its header, from the stream's
// `hello` and `list` events, and the row selectors other features read. Only this module writes it.
import type { SourceIcon, PageGroup, PageHeader, PageRow } from '@volant/shared/routes/listHeaderRoutes';
import type { ScopeView } from '@volant/shared/routes/selectionRoutes';
import type { PageEvent } from '@volant/shared/routes/pageEvents';
import type { ProviderDescriptor } from '@volant/shared/routes/newSessionRoutes';
import type { Store } from '../shell/store.js';
import { sourceIcons } from './list.js';
import { rowKey } from './listState.js';

const NO_PROVIDERS: readonly ProviderDescriptor[] = [];

export interface Listed {
  readonly groups: readonly PageGroup[];
  /** What the list's header shows: the sources of the server's list header; null before the server sent it. */
  readonly header: PageHeader | null;
}

/**
 * The groups without Open in VS Code, the open with no file, which the server runs with `row-command`, for a paired device's page:
 * VS Code starts on the computer that runs the server, where the operator using the device is not, and a phone or tablet cannot run it.
 */
function withoutVsCode(groups: readonly PageGroup[]): readonly PageGroup[] {
  return groups.map((group) => ({ ...group, rows: group.rows.map((row) => (row.opens.some((one) => one.file === undefined) ? { ...row, opens: row.opens.filter((one) => one.file !== undefined) } : row)) }));
}

/**
 * Adds the list slice to the store and gives its selectors and the page's writes from its stream. `local` says whether the page is this
 * computer's, whose rows keep Open in VS Code; `scope` is the page's scope, whose work item's row is the selected one.
 */
export function listSlice(store: Store, connection: { local(): boolean }, session: { scope(): ScopeView | null }) {
  const slice = store.own<'list', Listed>('list', { groups: [], header: null });
  const rows = (): readonly Readonly<PageRow>[] => slice.get().groups.flatMap((group) => group.rows);
  /** The list's row of the selected work item, which carries its actions; null before a select or while the list lacks it. */
  const row = (): Readonly<PageRow> | null => {
    const id = session.scope()?.workItemId ?? null;

    return id === null ? null : (rows().find((one) => one.workItemId === id) ?? null);
  };

  return {
    // ---- Selectors ----
    /** The list's groups and header. */
    get: slice.get,
    /** Runs `listener` after each change of the list, as a `list` event's, with the value before it. */
    subscribe: slice.subscribe,
    row,
    /** A row of the list by its key (`rowKey`); null for one it does not have. */
    rowByKey: (key: string): Readonly<PageRow> | null => rows().find((one) => rowKey(one) === key) ?? null,
    /** The source kinds' declared logos by kind, from the list's header. */
    icons: (): Readonly<Record<string, SourceIcon>> => sourceIcons(slice.get().header),
    /** The registered providers, whose marks the rows draw, from the list's header. */
    providers: (): readonly ProviderDescriptor[] => slice.get().header?.providers ?? NO_PROVIDERS,
    /** The page's title: "(2) Volant Code" while the Blocked on you group holds two work items, else "Volant Code". */
    title: (): string => {
      const needs = slice.get().groups.find((group) => group.key === 'blocked')?.rows.length ?? 0;

      return needs === 0 ? 'Volant Code' : `(${needs}) Volant Code`;
    },
    /** The first row waiting on you in Blocked on you, which the empty conversation pane offers. */
    firstBlocked: (): { workItemId: number; title: string } | null => {
      const blocked = slice.get().groups.find((group) => group.key === 'blocked')?.rows.find((one) => one.workItemId !== null && one.stripe !== null);

      return blocked === undefined ? null : { workItemId: blocked.workItemId!, title: blocked.title };
    },
    /** A work item's title as its row shows it, or "Work item" while the list lacks it. */
    titleOf: (workItemId: number): string => rows().find((one) => one.workItemId === workItemId)?.title ?? 'Work item',
    /** Whether the selected work item is in Ready for review. */
    review: (): boolean => {
      const selected = row();

      return selected !== null && slice.get().groups.some((group) => group.key === 'review' && group.rows.includes(selected));
    },

    // ---- Writes ----
    /** Takes one event of the stream; a paired device's page keeps no Open in VS Code. */
    apply: (event: PageEvent): void => {
      if (event.type !== 'hello' && event.type !== 'list') {
        return;
      }

      const now = slice.get();
      const groups = event.groups === undefined ? now.groups : connection.local() ? event.groups : withoutVsCode(event.groups);

      slice.set({ groups, header: event.header ?? now.header });
    },
  };
}

export type ListSlice = ReturnType<typeof listSlice>;
