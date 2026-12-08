// The New session form (PRD R122), drawn from the `newSession` slice (newSession.ts), with the folder browser over it.
import type { FolderPlaces } from '@switchboard/shared/routes/newSessionRoutes';
import type { PageHeader } from '@switchboard/shared/routes/listHeaderRoutes';
import { GrowingText } from '../dialogs/grow.js';
import { ProviderMark } from '../shell/providerIcons.js';
import { FolderBrowser } from './folderBrowser.js';
import { ListDialogFrame as Frame } from './listDialogFrame.js';
import { OTHER_MODEL, RUN_AS } from './newSession.js';
import type { NewSession, NewSessionForm as Form } from './newSession.js';

/** The Model list's Default: the configured model, else the provider's own default, named once the server listed the providers. */
function defaultLabel(form: Form, configured: string): string {
  const name = form.installed?.find((one) => one.id === form.provider)?.label;

  return configured !== '' ? `Default (${configured})` : name === undefined ? 'Default' : `Default (${name}'s default)`;
}

/** The folder list's groups, each folder once, filtered by the typed text unless it is a folder of the list. */
export function folderGroups(places: Readonly<FolderPlaces> | null, typed: string): Array<{ label: string; folders: string[] }> {
  const all = places === null ? [] : [...places.recent, ...places.repoRoots, ...places.worktrees];
  const text = typed.trim().toLocaleLowerCase();
  const filter = text !== '' && !all.some((one) => one.toLocaleLowerCase() === text);
  const keep = (folders: string[]) => (filter ? folders.filter((one) => one.toLocaleLowerCase().includes(text)) : folders);

  return [
    { label: 'Recent', folders: keep(places?.recent ?? []) },
    { label: 'Repo roots', folders: keep(places?.repoRoots ?? []) },
    { label: 'Worktrees', folders: keep(places?.worktrees ?? []) },
  ].filter((group) => group.folders.length > 0);
}

/** A select's options, the chosen one selected. */
function Options({ items, chosen }: { items: ReadonlyArray<{ value: string; label: string }>; chosen: string }) {
  return (
    <>
      {items.map((item) => (
        <option value={item.value} selected={item.value === chosen}>
          {item.label}
        </option>
      ))}
    </>
  );
}

/**
 * The form: Folder, Provider (hidden with one installed), Model, an optional First message, Run as once there is one, and More options' Run a
 * schedule now (PRD R82), which hides the other fields; or the folder browser over it. `local`: whether the page is this computer's.
 */
export function NewSessionForm({ session, header, local }: { session: NewSession; header: PageHeader | null; local: boolean }) {
  const form = session.get();
  const dismiss = (): void => session.close();
  const escape = (): void => {
    if (!session.escape()) dismiss();
  };

  if (form.browser !== null) {
    return <FolderBrowser browser={form.browser} places={form.places} local={local} session={session} dismiss={dismiss} />;
  }

  const schedules = header?.schedules ?? [];
  const scheduled = form.schedule !== '' && schedules.some((one) => one.name === form.schedule);
  const installed = form.installed;
  const message = form.prompt.trim() !== '';
  const configured = form.models[form.provider] ?? '';
  const choices = form.choices[form.provider] ?? [];
  const ready = !form.busy && (scheduled || (form.folder.trim() !== '' && form.folderError === null && installed !== null && installed.length > 0 && (form.model !== OTHER_MODEL || form.otherModel.trim() !== '')));
  const label = scheduled ? 'Run' : message && form.run === 'wait' ? 'Add' : 'Start';
  const groups = folderGroups(form.places, form.folder);

  return (
    <Frame
      title="New session"
      dismiss={dismiss}
      escape={escape}
      focus=".dialog-prompt"
      buttons={
        <>
          <button type="button" class="dialog-button secondary" data-action="list-dialog-cancel" data-dismiss disabled={form.busy} onClick={dismiss}>
            Cancel
          </button>
          <button type="button" class="dialog-button primary" data-action="list-dialog-go" disabled={!ready} onClick={() => void session.go()}>
            {label}
          </button>
        </>
      }
    >
      {scheduled ? null : (
        <>
          <div class="dialog-field folder-field">
            <label class="dialog-label" for="new-session-folder">
              Folder
            </label>
            <div class="folder-combo">
              <input
                id="new-session-folder"
                class="dialog-select folder-input"
                data-field="folder"
                value={form.folder}
                placeholder="Choose or type a folder"
                autocomplete="off"
                spellcheck={false}
                role="combobox"
                aria-expanded={form.folderOpen}
                aria-controls="new-session-folders"
                onInput={(event) => session.typeFolder(event.currentTarget.value, true)}
                onChange={(event) => session.typeFolder(event.currentTarget.value, false)}
              />
              <button type="button" class="icon folder-toggle" data-action="list-folder-toggle" title="Show folders" aria-label="Show folders" onClick={() => session.toggleFolders()}>
                <span class={`codicon codicon-chevron-${form.folderOpen ? 'up' : 'down'}`} aria-hidden="true"></span>
              </button>
            </div>
            {form.folderOpen ? (
              <ul id="new-session-folders" class="folder-menu" role="listbox" aria-label="Folders">
                {groups.map((group) => (
                  <>
                    <li class="folder-group" role="presentation">
                      {group.label}
                    </li>
                    {group.folders.map((one) => (
                      <li role="none">
                        <button type="button" class="folder-row" role="option" aria-selected={one === form.folder} data-action="list-folder-pick" data-path={one} title={one} onClick={() => session.pickFolder(one)}>
                          <span class="folder-name">{one}</span>
                        </button>
                      </li>
                    ))}
                  </>
                ))}
                <li role="none">
                  <button type="button" class="folder-row browse" role="option" data-action="list-folder-browse" onClick={() => session.browseFolders()}>
                    <span class="folder-name">Browse…</span>
                  </button>
                </li>
              </ul>
            ) : null}
            {form.folderError === null ? null : <span class="dialog-error">{form.folderError}</span>}
          </div>
          {installed === null ? (
            <p class="dialog-detail">Loading the providers…</p>
          ) : installed.length > 1 ? (
            <div class="dialog-field">
              <span class="dialog-label">Provider</span>
              <div class="provider-switch" role="group" aria-label="Provider">
                {installed.map((one) => (
                  <button type="button" class="provider-option" data-action="list-provider" data-provider={one.id} aria-pressed={one.id === form.provider} onClick={() => session.chooseProvider(one.id)}>
                    <ProviderMark provider={one.id} mark={one} class="provider-option-mark" />
                    <span>{one.label}</span>
                  </button>
                ))}
              </div>
            </div>
          ) : null}
          <label class="dialog-field">
            <span class="dialog-label">Model</span>
            <select class="dialog-select" data-field="model" onChange={(event) => session.setModel(event.currentTarget.value)}>
              <Options
                items={[{ value: '', label: defaultLabel(form, configured) }, ...choices.map((one) => ({ value: one.id, label: one.label })), { value: OTHER_MODEL, label: 'Other…' }]}
                chosen={form.model}
              />
            </select>
            {form.model === OTHER_MODEL ? <input class="dialog-select" data-field="otherModel" value={form.otherModel} placeholder="Model name" maxLength={200} autocomplete="off" spellcheck={false} aria-label="Model name" onInput={(event) => session.setOtherModel(event.currentTarget.value)} /> : null}
          </label>
          <label class="dialog-field">
            <span class="dialog-label">First message</span>
            <GrowingText class="dialog-prompt" data-field="prompt" rows={3} placeholder="Optional. Leave empty to start without a message." value={form.prompt} onInput={(event) => session.setPrompt(event.currentTarget.value)} />
          </label>
          {message ? (
            <fieldset class="dialog-field run-as">
              <legend>Run as</legend>
              <div class="dialog-card">
              {RUN_AS.map((one) => (
                <label class="dialog-choice">
                  <input type="radio" name="new-session-run" data-field="run" value={one.value} checked={form.run === one.value} onInput={(event) => event.currentTarget.checked && session.setRun(one.value)} />
                  <span>{one.label}</span>
                </label>
              ))}
              </div>
            </fieldset>
          ) : null}
        </>
      )}
      {schedules.length === 0 ? null : (
        <div class="dialog-field more-options">
          <button type="button" class="more-options-toggle" data-action="list-more-options" aria-expanded={form.more} onClick={() => session.toggleMore()}>
            <span class={`codicon codicon-chevron-${form.more ? 'down' : 'right'}`} aria-hidden="true"></span>
            <span>More options</span>
          </button>
          {form.more ? (
            <label class="dialog-field">
              <span class="dialog-label">Run a schedule now</span>
              <select class="dialog-select" data-field="schedule" onChange={(event) => session.setSchedule(event.currentTarget.value)}>
                <Options items={[{ value: '', label: 'None' }, ...schedules.map((one) => ({ value: one.name, label: `Run ${one.name} now · ${one.playbook}` }))]} chosen={form.schedule} />
              </select>
              {scheduled ? <span class="dialog-note">The schedule's playbook and folder are used; the other fields are hidden.</span> : null}
            </label>
          ) : null}
        </div>
      )}
      {(form.refusal ?? form.error) === null ? null : <p class="dialog-error" role="alert">{form.refusal ?? form.error}</p>}
    </Frame>
  );
}
