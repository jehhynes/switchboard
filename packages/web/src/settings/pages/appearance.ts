import type { Section } from '../fields.js';
import { fixedPage } from '../settingsPage.js';
import { BACKGROUND_SCHEME_FIELDS } from './background.js';

/** The Appearance page: the background image behind the pages for each colour scheme, with its Dim and Blur, which its block draws as sliders. */
function appearanceFields(): Section[] {
  return [
    { heading: 'Light', block: 'background', scheme: 'light', fields: [BACKGROUND_SCHEME_FIELDS.light.dim, BACKGROUND_SCHEME_FIELDS.light.blur] },
    { heading: 'Dark', block: 'background', scheme: 'dark', fields: [BACKGROUND_SCHEME_FIELDS.dark.dim, BACKGROUND_SCHEME_FIELDS.dark.blur] },
  ];
}

export const APPEARANCE = fixedPage('App', 'appearance', 'Appearance', 'The background image behind the pages for each colour scheme, on every device.', appearanceFields);
