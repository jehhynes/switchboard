import type { Section } from '../fields.js';
import { fixedPage } from '../settingsPage.js';

/** The Appearance page: the background image behind the pages, with its Dim and Blur. */
function appearanceFields(): Section[] {
  return [{ heading: 'Background image', block: 'background', fields: [] }];
}

export const APPEARANCE = fixedPage('App', 'appearance', 'Appearance', 'The background image behind the pages, on every device.', appearanceFields);
