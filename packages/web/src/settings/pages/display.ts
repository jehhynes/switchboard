import { ALERTS_FIELDS, WEB_FIELDS } from '@switchboard/domain/settings/sections';
import { type Section, declaredAt } from '../fields.js';
import { fixedPage } from '../settingsPage.js';

/** The Alerts and display page: where needs-you alerts show and how conversations show replies and message times. */
function displayFields(): Section[] {
  return [
    { heading: 'Notifications', fields: [declaredAt(ALERTS_FIELDS, 'alerts', 'surface'), declaredAt(ALERTS_FIELDS, 'alerts', 'needsYouSound')] },
    { heading: 'Conversations', fields: [declaredAt(WEB_FIELDS, 'web', 'messageTimes'), declaredAt(WEB_FIELDS, 'web', 'foldReplyDetails')] },
  ];
}

export const DISPLAY = fixedPage('App', 'display', 'Alerts and display', 'How the pages tell you that work needs you, and how they show conversations.', displayFields, ['alerts']);
