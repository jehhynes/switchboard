// The list's open groups and bands (architecture.md § Web page, State): which groups the list shows collapsed, kept on this device, and which
// Done bands the operator opened or closed this page load. Only this module writes it.
import { device } from '../shell/deviceStorage.js';
import type { Store } from '../shell/store.js';
import { bandOpen, collapsedGroups, GROUPS_KEY } from './listState.js';

export interface OpenGroups {
  /** The collapsed groups, by key. */
  readonly collapsed: ReadonlySet<string>;
  /** The Done bands the operator opened or closed, by `<group>:<band>`; the rest follow `OPEN_BANDS`. Kept until the page reloads. */
  readonly bands: ReadonlyMap<string, boolean>;
}

/** Adds the slice to the store, starting from the groups this device opened or closed on an earlier load, and gives its selectors and commands. */
export function listGroups(store: Store) {
  const slice = store.own<'listGroups', OpenGroups>('listGroups', { collapsed: collapsedGroups(device.read(GROUPS_KEY)), bands: new Map() });
  /** Keeps a group's open or closed choice for the next load; a page whose storage refuses keeps it until it reloads. */
  const keep = (group: string, open: boolean): void => {
    const read = device.readJson(GROUPS_KEY);
    const kept = read !== null && typeof read === 'object' && !Array.isArray(read) ? (read as Record<string, boolean>) : {};

    // Storage full or refused: the choice lasts this load.
    device.writeJson(GROUPS_KEY, { ...kept, [group]: open });
  };
  const withGroup = (group: string, open: boolean): ReadonlySet<string> => {
    const collapsed = new Set(slice.get().collapsed);

    if (open) collapsed.delete(group);
    else collapsed.add(group);
    keep(group, open);
    return collapsed;
  };

  return {
    // ---- Selectors ----
    get: slice.get,
    subscribe: slice.subscribe,

    // ---- Commands ----
    /** Opens or closes a group, keeping the choice. */
    toggleGroup: (group: string): void => slice.set({ ...slice.get(), collapsed: withGroup(group, slice.get().collapsed.has(group)) }),
    /** Opens or closes a band, by `<group>:<band>`. */
    toggleBand: (band: string): void => slice.set({ ...slice.get(), bands: new Map(slice.get().bands).set(band, !bandOpen(band, slice.get().bands)) }),
    /** Opens a group, keeping the choice, and its band `band` where given, so a row of it shows. */
    show: (group: string, band: string | null): void =>
      slice.set({ collapsed: withGroup(group, true), bands: band === null ? slice.get().bands : new Map(slice.get().bands).set(`${group}:${band}`, true) }),
  };
}

export type ListGroups = ReturnType<typeof listGroups>;
