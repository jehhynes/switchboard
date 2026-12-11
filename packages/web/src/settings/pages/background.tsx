import { BACKGROUND_FIELDS } from '@volant/domain/settings/sections';
import { BACKGROUND_IMAGE, MAX_BACKGROUND_BYTES } from '@volant/shared/routes/backgroundRoutes';
import { declaredAt, getAt, type Field } from '../fields.js';
import type { EditorState } from '../settingsModel.js';
import type { Handlers } from '../settingsView.js';

/** The background image as Settings shows it: its version, null with none, whether an upload or removal is on its way, and why the last one failed. */
export interface BackgroundView {
  image: string | null;
  busy: boolean;
  error: string | null;
}

export const NO_BACKGROUND = (): BackgroundView => ({ image: null, busy: false, error: null });

/** The image's address for a version, which every page loads by: each version's own, so no browser shows an older one from its cache. */
export const backgroundAddress = (version: string): string => `${BACKGROUND_IMAGE.path}?v=${encodeURIComponent(version)}`;

/** The file types Choose image… offers, which the server checks by their first bytes. */
const ACCEPT = 'image/png,image/jpeg,image/webp';

const DIM = declaredAt(BACKGROUND_FIELDS, 'web.background', 'dim');
const BLUR = declaredAt(BACKGROUND_FIELDS, 'web.background', 'blur');

/** A declared integer's default, which the page uses while the key is unset. */
const defaultOf = (key: string): number => BACKGROUND_FIELDS.find((field) => field.key === key)!.default as number;

/** Dim and Blur as the draft has them, their defaults where unset or not a number. */
export function backgroundValues(value: unknown): { dim: number; blur: number } {
  const read = (path: string, key: string): number => {
    const set = getAt(value as never, path);

    return typeof set === 'number' ? set : defaultOf(key);
  };

  return { dim: read(DIM.path, 'dim'), blur: read(BLUR.path, 'blur') };
}

/** One slider: its label and help, the range, and its value with its unit. */
function Slider({ field, value, min, max, unit, on }: { field: Field; value: number; min: number; max: number; unit: string; on: Handlers }) {
  const id = `settings-field-${field.path.replace(/[^A-Za-z0-9_-]/g, '_')}`;

  return (
    <div class="settings-row range" data-path={field.path}>
      <div class="settings-caption">
        <label for={id}>{field.label}</label>
        <p class="settings-help" id={`${id}-help`}>
          {field.help}
        </p>
      </div>
      <div class="settings-input settings-range">
        <input type="range" id={id} min={min} max={max} step={1} value={value} aria-describedby={`${id}-help`} aria-valuetext={`${value} ${unit === '%' ? 'percent' : 'pixels'}`} onInput={(event) => on.edit(field, (event.currentTarget as HTMLInputElement).value)} />
        <output for={id} class="settings-range-value">
          {value}
          {unit === '%' ? '%' : ` ${unit}`}
        </output>
      </div>
    </div>
  );
}

/**
 * Appearance's background image: its thumbnail, Choose image… and Remove, which take effect at once on every device, then Dim and Blur, which
 * Save writes with the other settings. Below either default it says that text may be hard to read.
 */
export function BackgroundBlock({ state, background, on }: { state: EditorState; background: BackgroundView; on: Handlers }) {
  const { dim, blur } = backgroundValues(state.value);
  const declared = (key: string) => BACKGROUND_FIELDS.find((field) => field.key === key)!;
  const low = dim < defaultOf('dim') || blur < defaultOf('blur');

  return (
    <div class="settings-background" data-key="settings-background">
      <div class="settings-row background-image">
        <div class="settings-caption">
          <span class="settings-label">Image</span>
          <p class="settings-help">PNG, JPEG or WebP, up to {MAX_BACKGROUND_BYTES / (1024 * 1024)} MB. It covers the page behind its panes, in both schemes and on every device.</p>
        </div>
        <div class="settings-input">
          {background.image === null ? (
            <span class="background-thumb empty">No image</span>
          ) : (
            <img class="background-thumb" src={backgroundAddress(background.image)} alt="The background image" />
          )}
          <span class="settings-browser-actions">
            <label class={`dialog-button secondary background-choose${background.busy ? ' disabled' : ''}`}>
              Choose image…
              <input
                type="file"
                accept={ACCEPT}
                disabled={background.busy}
                onChange={(event) => {
                  const input = event.currentTarget as HTMLInputElement;
                  const file = input.files?.[0];

                  input.value = '';

                  if (file !== undefined) on.setBackground(file);
                }}
              />
            </label>
            <button type="button" class="dialog-button secondary" disabled={background.busy || background.image === null} onClick={on.removeBackground}>
              Remove
            </button>
          </span>
        </div>
        {background.error === null ? null : (
          <div class="settings-row-errors">
            <span class="settings-field-error" role="alert">
              {background.error}
            </span>
          </div>
        )}
      </div>
      <Slider field={DIM} value={dim} min={declared('dim').min!} max={declared('dim').max!} unit="%" on={on} />
      <Slider field={BLUR} value={blur} min={declared('blur').min!} max={declared('blur').max!} unit="px" on={on} />
      {low ? (
        <p class="settings-warning background-low" role="status">
          Below the defaults ({defaultOf('dim')}% and {defaultOf('blur')} px), text can be hard to read over a bright image.
        </p>
      ) : null}
    </div>
  );
}
