import { PRIMARY_REPO_FIELD, REPO_FIELDS } from '@volant/domain/settings/sections';
import type { Issue, Json } from '@volant/shared/routes/settingsRoutes';
import { Errors } from '../fieldRows.js';
import { type FieldOption, type Section, declaredField, getAt, isObject, withCurrent } from '../fields.js';
import type { EditorState } from '../settingsModel.js';
import { type SettingsPage, item, settingsPage } from '../settingsPage.js';
import type { Handlers } from '../settingsView.js';

/** A `repos` entry as the page shows it; a key the entry lacks or holds as another type shows empty. */
export interface RepoRow {
  name: string;
  folder: string;
}

const LEDE = 'The repositories sessions run in, each with its main checkout. Sources and schedules name them, and rows name every one but the primary repository.';

/** The repositories of the settings being edited; on a paired device, which reads no `repos`, the file's as the server gave them. */
export function repoRows(state: EditorState): RepoRow[] {
  if (!state.local) {
    return [...(state.config.repos ?? [])];
  }

  const repos = state.value?.['repos'];
  const text = (value: Json | undefined): string => (typeof value === 'string' ? value : '');

  return Array.isArray(repos) ? repos.map((entry) => (isObject(entry) ? { name: text(entry['name']), folder: text(entry['folder']) } : { name: '', folder: '' })) : [];
}

/** The `repos` entry an issue names, such as 2 for `repos[2].folder`; null for an issue of the whole list or of another setting. */
export function repoIndex(issue: Issue): number | null {
  const index = /^repos\[(\d+)\]/.exec(issue.path)?.[1];

  return index === undefined ? null : Number(index);
}

/** A select's choices of the listed repositories, each with its folder as its tooltip, after None, keeping a chosen name the list lacks. */
export function repoOptions(state: EditorState, current: Json | undefined): FieldOption[] {
  const named = repoRows(state).filter((row) => row.name !== '');

  return withCurrent([{ value: '', label: 'None' }, ...named.map((row) => ({ value: row.name, label: row.name, title: row.folder }))], current);
}

/** The page's sections: the list, then the primary repository, chosen from it once it lists one or while one is set. */
function reposSections(state: EditorState): Section[] {
  const current = getAt(state.value ?? undefined, 'primaryRepo');
  const offered = current !== undefined || repoRows(state).some((row) => row.name !== '');

  return [
    { heading: '', block: 'repos', fields: [] },
    ...(offered ? [{ heading: '', fields: [{ ...declaredField(PRIMARY_REPO_FIELD, 'primaryRepo'), kind: 'select' as const, options: repoOptions(state, current) }] }] : []),
  ];
}

export const REPOS: SettingsPage = {
  category: 'Work',
  key: 'repos',
  owns: ['repos', 'primaryRepo'],
  holds: (page) => page === 'repos',
  entry: (state) => item(state, 'repos', 'Repositories'),
  pages: () => ['repos'],
  paths: () => ['repos', 'primaryRepo'],
  sections: reposSections,
  view: (state) =>
    settingsPage(
      state,
      'Repositories',
      reposSections(state),
      state.local ? [{ command: 'add-repo', label: 'Add repository', primary: true }] : [],
      state.local ? [] : ['Change repositories on the computer that runs Volant Code.'],
      LEDE,
      (issue) => repoIndex(issue) !== null,
    ),
};

const [NAME, FOLDER] = REPO_FIELDS;

/** The list: a row of Name and Folder for each repository, with Remove and the errors of that entry; read-only on a paired device. */
export function ReposBlock({ state, on }: { state: EditorState; on: Handlers }) {
  const rows = repoRows(state);

  if (rows.length === 0) {
    return (
      <div class="settings-row">
        <p class="settings-help">{state.local ? 'No repositories yet. Add each repository sessions run in.' : 'No repositories.'}</p>
      </div>
    );
  }

  const errors = state.errors;

  return (
    <>
      <div class="settings-row repo heading" aria-hidden="true">
        <span class="settings-help">{NAME!.label}</span>
        <span class="settings-help">{FOLDER!.label}</span>
      </div>
      {rows.map((row, index) => {
        const own = errors.filter((issue) => repoIndex(issue) === index).map((issue) => issue.message);

        return (
          <div class="settings-row repo" data-path={`repos[${index}]`}>
            {state.local ? (
              <>
                <input type="text" class="settings-text" aria-label={`${NAME!.label} of repository ${index + 1}`} title={NAME!.help} placeholder={NAME!.hint} value={row.name} onInput={(event) => on.editRepo(index, 'name', (event.currentTarget as HTMLInputElement).value)} />
                <input type="text" class="settings-text" aria-label={`${FOLDER!.label} of repository ${index + 1}`} title={FOLDER!.help} placeholder={FOLDER!.hint} value={row.folder} onInput={(event) => on.editRepo(index, 'folder', (event.currentTarget as HTMLInputElement).value)} />
                <button type="button" class="dialog-button secondary" aria-label={`Remove ${row.name || `repository ${index + 1}`}`} onClick={() => on.button({ command: 'remove-repo', label: 'Remove', argument: String(index) })}>
                  Remove
                </button>
              </>
            ) : (
              <>
                <span class="settings-label">{row.name}</span>
                <span class="settings-help settings-file">{row.folder}</span>
              </>
            )}
            {own.length === 0 ? null : (
              <div class="settings-row-errors">
                <Errors errors={own} />
              </div>
            )}
          </div>
        );
      })}
    </>
  );
}
