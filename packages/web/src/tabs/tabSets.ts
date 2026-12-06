// The tabs each work item showed on this device (architecture.md § Web page, Route and restore): the column's and the conversation pane's tab,
// and each feature's part under the name the page gives the feature, kept in local storage, so another work item and back, or a reload, brings
// them back.
import type { DeviceStorage } from '../shell/deviceStorage.js';

/** The column's and the conversation pane's tab, by kind (`TabKind.id`). */
export interface ChosenTabs {
  readonly side: string;
  readonly tab: string;
}

/**
 * A work item's tabs as this device left them: the tabs chosen, and each feature's fields (`TabSetPart`) by the feature's name, as whether the
 * Changes and Files tabs were open and their files, whether History is open, the link tabs, and the artifact shown and the file tabs. A set kept
 * before the parts had names has no `parts`, and holds every feature's fields beside `side` and `tab`.
 */
export interface TabSet extends ChosenTabs {
  readonly parts?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}

/** A feature's part of a work item's kept tabs: fields of its own. */
export interface TabSetPart {
  /** Whether a kept set's fields of the feature's are well formed; a set whose are not is malformed and left out. */
  valid(fields: Readonly<Record<string, unknown>>): boolean;
  /** Its fields while the page shows the work item; none keeps nothing. */
  keep(): Record<string, unknown>;
  /** Puts it back for the work item from its fields as kept, which are absent for none kept. */
  restore(fields: Readonly<Record<string, unknown>>, workItemId: number): void;
}

/** Where this device keeps each work item's tabs. */
export const TABS_KEY = 'switchboard.tabs';
/** How many work items' tabs it keeps, the latest. */
export const TAB_SETS_KEPT = 30;

/** A work item's key in the kept tab sets: not a bare number, so the sets keep their order, the latest last. */
export const tabSetKey = (workItemId: number): string => `w${workItemId}`;

/** A feature's fields in a kept set. */
const fieldsOf = (set: TabSet, name: string): Readonly<Record<string, unknown>> => (set.parts === undefined ? (set as unknown as Record<string, unknown>) : (set.parts[name] ?? {}));

const isRecord = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);

/** The tab sets kept, by {@link tabSetKey}, with the features' parts by name; any malformed one is left out. */
export function parseTabSets(raw: string | null, parts: Readonly<Record<string, TabSetPart>>): Record<string, TabSet> {
  try {
    const kept = JSON.parse(raw ?? '{}') as unknown;

    if (!isRecord(kept)) {
      return {};
    }

    return Object.fromEntries(
      Object.entries(kept).filter(
        ([key, set]) =>
          /^w[1-9][0-9]*$/.test(key) &&
          isRecord(set) &&
          typeof set['side'] === 'string' &&
          typeof set['tab'] === 'string' &&
          (set['parts'] === undefined || (isRecord(set['parts']) && Object.values(set['parts']).every(isRecord))) &&
          Object.entries(parts).every(([name, part]) => part.valid(fieldsOf(set as unknown as TabSet, name))),
      ),
    ) as Record<string, TabSet>;
  } catch {
    return {};
  }
}

/** The tab sets with a work item's set as the latest, the latest {@link TAB_SETS_KEPT}. */
export function withTabSet(sets: Record<string, TabSet>, workItemId: number, set: TabSet): Record<string, TabSet> {
  const key = tabSetKey(workItemId);

  return Object.fromEntries([...Object.entries(sets).filter(([one]) => one !== key), [key, set] as const].slice(-TAB_SETS_KEPT));
}

/** What the kept tab sets read and put back: the tabs chosen, and each feature's part by its name. */
export interface TabSetsInputs {
  storage: DeviceStorage;
  choice: { kept(): ChosenTabs; restore(set: ChosenTabs): void };
  parts: Readonly<Record<string, TabSetPart>>;
}

/** Each work item's kept tabs on this device, read again before each change, so the device's other pages keep theirs. */
export function tabSets(inputs: TabSetsInputs) {
  /** Whether local storage refused the last write. */
  let unkept = false;
  /** The sets as kept; null when none are kept and local storage refused the last write, as without it, so the page keeps them for itself. */
  const read = (): Record<string, TabSet> | null => {
    const kept = inputs.storage.read(TABS_KEY);

    return kept === null && unkept ? null : parseTabSets(kept, inputs.parts);
  };
  let sets: Record<string, TabSet> = read() ?? {};

  return {
    /** Keeps a work item's tabs as they show now, the latest `TAB_SETS_KEPT`, added to what this device's other pages kept since. */
    keep: (workItemId: number): void => {
      const parts = Object.fromEntries(Object.entries(inputs.parts).flatMap(([name, part]) => {
        const fields = part.keep();

        return Object.keys(fields).length === 0 ? [] : [[name, fields] as const];
      }));
      const set: TabSet = { ...inputs.choice.kept(), parts };
      const key = tabSetKey(workItemId);

      if (Object.keys(sets).at(-1) === key && JSON.stringify(sets[key]) === JSON.stringify(set)) {
        return;
      }

      sets = withTabSet(read() ?? sets, workItemId, set);
      unkept = !inputs.storage.writeJson(TABS_KEY, sets);
    },
    /** Puts back a work item's kept tabs, if it has any: each feature's part, then the tabs it showed. */
    restore: (workItemId: number | null): void => {
      sets = read() ?? sets;

      const set = workItemId === null ? undefined : sets[tabSetKey(workItemId)];

      if (set === undefined || workItemId === null) {
        return;
      }

      for (const [name, part] of Object.entries(inputs.parts)) {
        part.restore(fieldsOf(set, name), workItemId);
      }

      inputs.choice.restore(set);
    },
  };
}
