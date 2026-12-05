import type { Field, FieldView } from './fields.js';
import type { NewNameView } from './settingsPage.js';
import type { Handlers, View } from './settingsView.js';

const inputId = (path: string): string => `settings-field-${path.replace(/[^A-Za-z0-9_-]/g, '_')}`;

export function Errors({ errors }: { errors: readonly string[] }) {
  return (
    <>
      {errors.map((error) => (
        <span class="settings-field-error" role="alert">
          {error}
        </span>
      ))}
    </>
  );
}

/** A setting's row: its label and help on the left, its control on the right, and its errors under both. */
export function FieldRow({ field: shown, view, on }: { field: FieldView; view: View; on: Handlers }) {
  const { field } = shown;
  const id = inputId(field.path);

  if (field.kind === 'boolean') {
    return (
      <div class="settings-row boolean" data-path={field.path}>
        <SwitchRow id={id} label={field.label} required={field.required === true} help={field.help} checked={shown.checked} disabled={false} onChange={(checked) => on.edit(field, '', checked)} />
        {shown.errors.length === 0 ? null : (
          <div class="settings-row-errors">
            <Errors errors={shown.errors} />
          </div>
        )}
      </div>
    );
  }

  return (
    <div class={`settings-row ${field.kind}`} data-path={field.path}>
      <div class="settings-caption">
        <label for={id}>
          {field.label}
          {field.required === true ? <span class="settings-required">Required</span> : null}
        </label>
        {field.help === '' ? null : (
          <p class="settings-help" id={`${id}-help`}>
            {field.help}
          </p>
        )}
      </div>
      <div class="settings-input">
        <Input shown={shown} id={id} typed={view.typing.get(field.path)} on={on} />
      </div>
      {shown.errors.length === 0 ? null : (
        <div class="settings-row-errors">
          <Errors errors={shown.errors} />
        </div>
      )}
    </div>
  );
}

/**
 * An on/off setting: the whole row, its label, help and switch, is one label and so one target, highlighted as one on hover, press and focus
 * (operator decision 2026-11-27), with no area that takes presses beyond the box it shows.
 */
function SwitchRow({ id, label, required, help, checked, disabled, onChange }: { id: string; label: string; required: boolean; help: string; checked: boolean; disabled: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label class="settings-switch-row">
      <span class="settings-caption">
        <span class="settings-switch-label" id={`${id}-label`}>
          {label}
          {required ? <span class="settings-required">Required</span> : null}
        </span>
        {help === '' ? null : (
          <span class="settings-help" id={`${id}-help`}>
            {help}
          </span>
        )}
      </span>
      <span class="settings-switch">
        <input type="checkbox" role="switch" id={id} checked={checked} disabled={disabled} aria-labelledby={`${id}-label`} aria-describedby={help === '' ? undefined : `${id}-help`} onChange={(event) => onChange((event.currentTarget as HTMLInputElement).checked)} />
        <span class="settings-switch-track" aria-hidden="true"></span>
      </span>
    </label>
  );
}

function Input({ shown, id, typed, on }: { shown: FieldView; id: string; typed: string | undefined; on: Handlers }) {
  const { field } = shown;
  const described = field.help === '' ? undefined : `${id}-help`;

  if (field.kind === 'select') {
    const options = field.options ?? [];
    const chosen = typed ?? shown.selected;

    return (
      <select id={id} class="dialog-select settings-select" aria-describedby={described} onChange={(event) => on.edit(field, (event.currentTarget as HTMLSelectElement).value)}>
        {options.some((option) => option.value === chosen) ? null : <option value={chosen} selected hidden></option>}
        {options.map((option) => (
          <option value={option.value} title={option.title} selected={option.value === chosen}>
            {option.label}
          </option>
        ))}
      </select>
    );
  }

  const value = typed ?? shown.text;

  if (field.kind === 'list' || field.kind === 'prompt') {
    // A multiline box grows with its text up to 20 lines for a prompt and 8 for a list, then scrolls.
    const rows = Math.max(field.kind === 'prompt' ? 4 : 2, Math.min(field.kind === 'prompt' ? 20 : 8, value.split('\n').length + 1));

    return <textarea id={id} class={`settings-text ${field.kind}`} aria-describedby={described} rows={rows} placeholder={hintOf(field)} value={value} onInput={(event) => on.edit(field, (event.currentTarget as HTMLTextAreaElement).value)}></textarea>;
  }

  const numeric = field.kind === 'integer';
  const box = (
    <input
      type="text"
      id={id}
      class={`settings-text${numeric ? ' numeric' : ''}`}
      aria-describedby={described}
      inputMode={numeric ? 'numeric' : undefined}
      placeholder={hintOf(field)}
      required={field.required === true}
      value={value}
      spellcheck={false}
      onInput={(event) => on.edit(field, (event.currentTarget as HTMLInputElement).value)}
    />
  );

  // A unit follows its number, out of the label.
  return field.unit === undefined ? (
    box
  ) : (
    <span class="settings-with-unit">
      {box}
      <span class="settings-unit" aria-hidden="true">
        {field.unit}
      </span>
    </span>
  );
}

/** What an empty field shows: its hint, such as an example or where its value comes from, else its default. */
function hintOf(field: Field): string | undefined {
  return field.hint ?? (field.placeholder === undefined ? undefined : `Default: ${field.placeholder}`);
}

const KIND_FIELD: Field = { path: 'new-kind', label: 'Kind', kind: 'select', help: 'The plugin that reads the source. A second source of one kind, such as another GitHub repository, needs a name of its own.' };

/** A New page's name, with a source's kind or a playbook's namespace, and the name's error. */
export function NameFields({ names, on }: { names: NewNameView; on: Handlers }) {
  const nameField: Field = { path: 'new-name', label: names.label, kind: 'text', help: names.help };
  const name = (
    <div class="settings-input">
      <span class="settings-name">
        {names.namespace === undefined ? null : (
          <>
            <input type="text" id="settings-new-namespace" class="settings-text settings-namespace" aria-label="Namespace" placeholder="dev" list="settings-namespaces" value={names.namespace} spellcheck={false} onInput={(event) => on.editName('namespace', (event.currentTarget as HTMLInputElement).value)} />
            <datalist id="settings-namespaces">
              {(names.namespaces ?? []).map((one) => (
                <option value={one}></option>
              ))}
            </datalist>
            <span>:</span>
          </>
        )}
        <input type="text" id="settings-new-name" class="settings-text" placeholder={names.placeholder} value={names.name} spellcheck={false} onInput={(event) => on.editName('name', (event.currentTarget as HTMLInputElement).value)} />
      </span>
      <Errors errors={names.error === null ? [] : [names.error]} />
    </div>
  );

  return (
    <section class="settings-section">
      <div class="settings-card">
      {names.kinds === undefined ? null : (
        <div class="settings-row select" data-path="new-kind">
          <div class="settings-caption">
            <label for="settings-new-kind">Kind</label>
            <p class="settings-help">{KIND_FIELD.help}</p>
          </div>
          <div class="settings-input">
            <select id="settings-new-kind" class="dialog-select settings-select" onChange={(event) => on.editName('kind', (event.currentTarget as HTMLSelectElement).value)}>
              {names.kinds.map((kind) => (
                <option value={kind.value} selected={kind.value === names.kind}>
                  {kind.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      )}
      <div class="settings-row text" data-path="new-name">
        <div class="settings-caption">
          <label for="settings-new-name">{names.label}</label>
          <p class="settings-help">{nameField.help}</p>
        </div>
        {name}
      </div>
      </div>
    </section>
  );
}
