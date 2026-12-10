// The Model list of the New session form and of New session in this work item…'s draft: Default, the provider's choices and Other…, which
// shows a text box for the model's name.
import type { ModelChoice, ProviderDescriptor } from '@volant/shared/routes/newSessionRoutes';
import { OTHER_MODEL } from './newSession.js';

/** What a Model list shows: the provider chosen, the providers installed, each one's configured model and choices, and the model chosen. */
export interface ModelShown {
  readonly provider: string;
  readonly installed: ReadonlyArray<Readonly<ProviderDescriptor>> | null;
  /** Each provider's configured model, which Default names. */
  readonly models: Readonly<Record<string, string>>;
  readonly choices: Readonly<Record<string, ReadonlyArray<Readonly<ModelChoice>>>>;
  /** '' for Default, `OTHER_MODEL` for Other…, else a choice's id. */
  readonly model: string;
  readonly otherModel: string;
}

/** Default's label: the configured model, else the provider's own default, named once the server listed the providers. */
function defaultLabel(shown: ModelShown): string {
  const configured = shown.models[shown.provider] ?? '';
  const name = shown.installed?.find((one) => one.id === shown.provider)?.label;

  return configured !== '' ? `Default (${configured})` : name === undefined ? 'Default' : `Default (${name}'s default)`;
}

/** The Model list and, under Other…, the model name's box; `disabled` while what they choose for is sent. */
export function ModelSelect({ shown, disabled = false, setModel, setOtherModel }: { shown: ModelShown; disabled?: boolean; setModel(model: string): void; setOtherModel(name: string): void }) {
  const items = [{ value: '', label: defaultLabel(shown) }, ...(shown.choices[shown.provider] ?? []).map((one) => ({ value: one.id, label: one.label })), { value: OTHER_MODEL, label: 'Other…' }];

  return (
    <>
      <select class="dialog-select" data-field="model" aria-label="Model" disabled={disabled} onChange={(event) => setModel(event.currentTarget.value)}>
        {items.map((item) => (
          <option value={item.value} selected={item.value === shown.model}>
            {item.label}
          </option>
        ))}
      </select>
      {shown.model === OTHER_MODEL ? (
        <input class="dialog-select" data-field="otherModel" value={shown.otherModel} placeholder="Model name" maxLength={200} autocomplete="off" spellcheck={false} aria-label="Model name" disabled={disabled} onInput={(event) => setOtherModel(event.currentTarget.value)} />
      ) : null}
    </>
  );
}
