import { builtInSource } from '@switchboard/domain/sources/builtInSources';
import type { EditorConfig, Json } from '@switchboard/shared/routes/settingsRoutes';
import { ADHOC_SOURCE_KEYS, SOURCE_FIELDS } from '@switchboard/domain/settings/sections';
import { type Field, type Section, declaredAt, declaredField, getAt, setAt, withCurrent } from '../fields.js';
import type { EditorState } from '../settingsModel.js';
import { type NavEntry, type SettingsPage, add, entryPages, group, item, named, newPage, settingsPage } from '../settingsPage.js';

/** A source kind's name as the server gives it, else the kind. */
const sourceLabel = (kind: string, config?: EditorConfig): string => config?.sourceLabels?.[kind] ?? kind;

/** The settings every source has; a change of kind keeps only these, because each plugin rejects another's keys. */
export const COMMON_SOURCE_KEYS = SOURCE_FIELDS.map((entry) => entry.key);

/** A source's `kind`, or its name when it sets none (PRD R3). */
export function sourceKind(settings: Json | undefined | null, name: string): string {
  const kind = getAt(settings ?? undefined, `sources.${name}.kind`);

  return typeof kind === 'string' && kind !== '' ? kind : name;
}

/** A source's title: its kind's label, such as GitHub, or for a source named apart from its kind, the name and that label. */
export function sourceTitle(state: EditorState, name: string): string {
  const kind = sourceKind(state.value, name);

  return kind === name ? sourceLabel(name, state.config) : `${name} (${sourceLabel(kind, state.config)})`;

}

/**
 * A source's page: its kind's own fields under Connection and Advanced, and the keys every source has, with the kind under Advanced, since it
 * rarely changes once the source works. `sources.adhoc` offers only the keys it holds.
 */
export function sourceFields(state: EditorState, name: string): Section[] {
  const path = `sources.${name}`;
  const value = state.value ?? undefined;
  const adhoc = builtInSource(name)?.sourcesEntry === 'adhoc-root';
  const offered = adhoc ? ADHOC_SOURCE_KEYS : COMMON_SOURCE_KEYS;
  const common = (key: string): Field => declaredAt(SOURCE_FIELDS, path, key);
  const triage = state.playbookNames.filter((entry) => state.playbookValue(entry)?.kind === 'triage').map((entry) => ({ value: entry, label: entry }));
  const choices: Readonly<Record<string, Partial<Field>>> = {
    kind: { kind: 'select', options: withCurrent([{ value: '', label: `Same as the name (${name})` }, ...state.config.sourceKinds.map((entry) => ({ value: entry, label: sourceLabel(entry, state.config) }))], getAt(value, `${path}.kind`)) },
    namespace: { kind: 'select', options: withCurrent([{ value: '', label: 'Every namespace' }, ...state.namespaces.map((entry) => ({ value: entry, label: entry }))], getAt(value, `${path}.namespace`)) },
    triagePlaybook: { kind: 'select', options: withCurrent([{ value: '', label: 'None' }, ...triage], getAt(value, `${path}.triagePlaybook`)) },
    setupPrompt: { kind: 'prompt' },
  };
  const fields = (keys: readonly string[]): Field[] => keys.filter((key) => offered.includes(key)).map((key) => ({ ...common(key), ...choices[key] }));
  const kind = sourceKind(value, name);
  // The ad-hoc source has no kind, so a kind the file gives it, which the check refuses, adds no fields.
  const options = (adhoc ? [] : (state.config.sourceFields?.[kind] ?? [])).map((entry) => ({ field: declaredField(entry, `${path}.${entry.key}`), advanced: entry.advanced === true }));
  const plain = options.filter((entry) => !entry.advanced).map((entry) => entry.field);
  const advanced = [...fields(['kind']), ...options.filter((entry) => entry.advanced).map((entry) => entry.field)];
  const sections: Section[] = plain.length > 0 ? [{ heading: 'Connection', fields: plain }] : [];

  sections.push({ heading: 'Work', fields: fields(['repoRoot', 'namespace', 'triagePlaybook', 'setupPrompt', 'explorerFolders', 'pollIntervalSeconds']) });

  if (advanced.length > 0) {
    sections.push({ heading: 'Advanced', fields: advanced, advanced: true });
  }

  return sections;
}

function newSourceKind(state: EditorState): string {
  return state.newSource.kind || state.config.sourceKinds[0] || '';
}

function newSourceError(state: EditorState): string | null {
  const name = state.newSource.name.trim();

  return builtInSource(name) === null ? state.entryNameError('sources', name) : `${name} names Switchboard's own tickets; choose another name.`;
}

export const SOURCES: SettingsPage = {
  category: 'Work',
  key: 'sources',
  holds: (page) => page === 'new-source' || named(page, 'source:') !== null,
  entry: (state) => {
    const sources = state.sourceNames;
    const entries: NavEntry[] = sources.map((name) => item(state, `source:${name}`, sourceTitle(state, name), state.config.enabled[name] === true ? undefined : 'Off'));

    for (const kind of state.config.sourceKinds.filter((entry) => !sources.includes(entry))) {
      entries.push({ kind: 'add', key: `add-source:${kind}`, label: `New ${sourceLabel(kind, state.config)} source`, addSource: kind, current: false, dirty: false, errors: false });
    }

    entries.push(add(state, 'New source', 'new-source'));
    return group(state, 'sources', 'Sources', entries, undefined, 'sources');
  },
  ...entryPages('sources', (state) => state.sourceNames, sourceFields),
  view: (state, page) => {
    const name = named(page, 'source:');

    if (name !== null) {
      const kind = sourceKind(state.value, name);
      const notes = state.config.sourceKinds.includes(kind) ? [] : [`Switchboard has no source kind ${kind}.`];

      return settingsPage(state, sourceTitle(state, name), sourceFields(state, name), [{ command: 'remove-source', label: 'Remove source', argument: name, danger: true }], notes);
    }

    const { name: typed, touched } = state.newSource;

    return {
      ...newPage('New source'),
      newName: {
        label: 'Name',
        help: "Lowercase letters, digits and hyphens. It names the source's tickets, such as widgets-dashboard 63. Create adds the source to settings.json when you save.",
        placeholder: 'widgets-dashboard',
        name: typed,
        error: typed === '' && !touched ? null : newSourceError(state),
        kinds: state.config.sourceKinds.map((kind) => ({ value: kind, label: sourceLabel(kind, state.config) })),
        kind: newSourceKind(state),
      },
    };
  },
  create: (state, value) => {
    if (newSourceError(state) !== null) {
      state.newSource = { ...state.newSource, touched: true };
      return null;
    }

    const name = state.newSource.name.trim();
    const kind = newSourceKind(state);

    state.newSource = { name: '', kind: '', touched: false };
    return { value: setAt(value, `sources.${name}`, kind === name ? {} : { kind }), page: `source:${name}` };
  },
  name: (state, part, text) => {
    state.newSource = { ...state.newSource, [part === 'kind' ? 'kind' : 'name']: text };
  },
};
