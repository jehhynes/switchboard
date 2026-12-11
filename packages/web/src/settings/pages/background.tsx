import { BACKGROUND_FIELDS } from '@volant/domain/settings/sections';
import { BACKGROUND_IMAGE, MAX_BACKGROUND_BYTES } from '@volant/shared/routes/backgroundRoutes';
import { BACKGROUND_SCHEMES } from '@volant/shared/settings/backgroundScheme';
import type { BackgroundScheme } from '@volant/shared/settings/backgroundScheme';
import { declaredAt, getAt, type Field, type FieldView } from '../fields.js';
import { Errors } from '../fieldRows.js';
import type { EditorState } from '../settingsModel.js';
import type { Handlers } from '../settingsView.js';

/** A scheme's background image as Settings shows it: its version, null with none, whether an upload or removal is on its way, and why the last one failed. */
export interface BackgroundSlot {
  image: string | null;
  busy: boolean;
  error: string | null;
}

/** Each colour scheme's background image as Settings shows it. */
export type BackgroundView = Record<BackgroundScheme, BackgroundSlot>;

export const NO_BACKGROUND = (): BackgroundView => ({ light: { image: null, busy: false, error: null }, dark: { image: null, busy: false, error: null } });

/** A scheme's image's address for a version, which every page loads by: each version's own, so no browser shows an older one from its cache. */
export const backgroundAddress = (scheme: BackgroundScheme, version: string): string => `${BACKGROUND_IMAGE.path}?scheme=${scheme}&v=${encodeURIComponent(version)}`;

/** The file types Choose image… offers, which the server checks by their first bytes. */
const ACCEPT = 'image/png,image/jpeg,image/webp';

/** Each scheme's Dim and Blur, at `web.background.<scheme>`. */
export const BACKGROUND_SCHEME_FIELDS = Object.fromEntries(
  BACKGROUND_SCHEMES.map((scheme) => [scheme, { dim: declaredAt(BACKGROUND_FIELDS, `web.background.${scheme}`, 'dim'), blur: declaredAt(BACKGROUND_FIELDS, `web.background.${scheme}`, 'blur') }]),
) as Readonly<Record<BackgroundScheme, { readonly dim: Field; readonly blur: Field }>>;

/** A declared integer's default, which the page uses while the key is unset. */
const defaultOf = (key: string): number => BACKGROUND_FIELDS.find((field) => field.key === key)!.default as number;

/** A scheme's Dim and Blur as the draft has them, their defaults where unset or not a number. */
export function backgroundValues(value: unknown, scheme: BackgroundScheme): { dim: number; blur: number } {
  const read = (field: Field, key: string): number => {
    const set = getAt(value as never, field.path);

    return typeof set === 'number' ? set : defaultOf(key);
  };

  return { dim: read(BACKGROUND_SCHEME_FIELDS[scheme].dim, 'dim'), blur: read(BACKGROUND_SCHEME_FIELDS[scheme].blur, 'blur') };
}

/** One slider: its label and help, the range, its value with its unit, and the errors that name it. */
function Slider({ field, value, min, max, unit, errors, on }: { field: Field; value: number; min: number; max: number; unit: string; errors: readonly string[]; on: Handlers }) {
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
      {errors.length === 0 ? null : (
        <div class="settings-row-errors">
          <Errors errors={errors} />
        </div>
      )}
    </div>
  );
}

/** The thumbnail's width (settings.css), which scales Blur from the screen's width to its own. */
const THUMB_PX = 192;

/**
 * Appearance's background image for one colour scheme: its thumbnail, which previews the draft's Dim and Blur over that scheme's colours whichever
 * scheme the device shows, Choose image… and Remove, which take effect at once on every device, then Dim and Blur, which Save writes with the
 * other settings. Below either default it says that text may be hard to read. `fields` are its section's Dim and Blur, whose errors show under
 * their sliders.
 */
export function BackgroundBlock({ state, scheme, background, fields, on }: { state: EditorState; scheme: BackgroundScheme; background: BackgroundSlot; fields: readonly FieldView[]; on: Handlers }) {
  const { dim, blur } = backgroundValues(state.value, scheme);
  const declared = BACKGROUND_SCHEME_FIELDS[scheme];
  const errors = (field: Field): readonly string[] => fields.find((shown) => shown.field.path === field.path)?.errors ?? [];
  const range = (key: string) => BACKGROUND_FIELDS.find((field) => field.key === key)!;
  const low = dim < defaultOf('dim') || blur < defaultOf('blur');
  const screen = window.innerWidth > 0 ? window.innerWidth : 1920;

  return (
    <div class="settings-background" data-key={`settings-background-${scheme}`} data-scheme={scheme}>
      <div class="settings-row background-image">
        <div class="settings-caption">
          <span class="settings-label">Image</span>
          <p class="settings-help">
            PNG, JPEG or WebP, up to {MAX_BACKGROUND_BYTES / (1024 * 1024)} MB. It covers the page behind its panes on every device that shows the {scheme} scheme.
          </p>
        </div>
        <div class="settings-input">
          {background.image === null ? (
            <span class="background-thumb empty">No image</span>
          ) : (
            <span class="background-thumb" style={{ '--vc-thumb-dim': `${dim}%`, '--vc-thumb-blur': `${((blur * THUMB_PX) / screen).toFixed(2)}px` }}>
              <img src={backgroundAddress(scheme, background.image)} alt={`The ${scheme} background image`} />
            </span>
          )}
          <span class="settings-browser-actions">
            <label class={`dialog-button secondary background-choose${background.busy ? ' disabled' : ''}`}>
              Choose image…
              <input
                type="file"
                accept={ACCEPT}
                aria-label={`Choose the ${scheme} background image`}
                disabled={background.busy}
                onChange={(event) => {
                  const input = event.currentTarget as HTMLInputElement;
                  const file = input.files?.[0];

                  input.value = '';

                  if (file !== undefined) on.setBackground(scheme, file);
                }}
              />
            </label>
            <button type="button" class="dialog-button secondary" aria-label={`Remove the ${scheme} background image`} disabled={background.busy || background.image === null} onClick={() => on.removeBackground(scheme)}>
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
      <Slider field={declared.dim} value={dim} min={range('dim').min!} max={range('dim').max!} unit="%" errors={errors(declared.dim)} on={on} />
      <Slider field={declared.blur} value={blur} min={range('blur').min!} max={range('blur').max!} unit="px" errors={errors(declared.blur)} on={on} />
      {low ? (
        <p class="settings-warning background-low" role="status">
          Below the defaults ({defaultOf('dim')}% and {defaultOf('blur')} px), text can be hard to read over a bright image.
        </p>
      ) : null}
    </div>
  );
}
