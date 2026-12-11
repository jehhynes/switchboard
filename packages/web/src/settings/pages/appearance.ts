import type { Section } from '../fields.js';
import { fixedPage } from '../settingsPage.js';
import { BLUR, DIM } from './background.js';

/** The Appearance page: the background image behind the pages, with its Dim and Blur, which its block draws as sliders. */
function appearanceFields(): Section[] {
  return [{ heading: 'Background image', block: 'background', fields: [DIM, BLUR] }];
}

export const APPEARANCE = fixedPage('App', 'appearance', 'Appearance', 'The background image behind the pages, on every device.', appearanceFields);
