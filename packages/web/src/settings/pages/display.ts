import { ALERTS_FIELDS, WEB_FIELDS } from '@volant/domain/settings/sections';
import { type Section, declaredAt } from '../fields.js';
import { fixedPage } from '../settingsPage.js';

/** The Alerts and display page: notifications, conversations, the background image, and embedded browser tabs. */
function displayFields(): Section[] {
  return [
    { heading: 'Notifications', fields: [declaredAt(ALERTS_FIELDS, 'alerts', 'surface'), declaredAt(ALERTS_FIELDS, 'alerts', 'needsYouSound')] },
    { heading: 'Conversations', fields: [declaredAt(WEB_FIELDS, 'web', 'messageTimes'), declaredAt(WEB_FIELDS, 'web', 'foldReplyDetails'), declaredAt(WEB_FIELDS, 'web', 'holdToTalk')] },
    { heading: 'Appearance', block: 'background', fields: [] },
    { heading: 'Embedded browser', block: 'browser', fields: [declaredAt(WEB_FIELDS, 'web', 'iframeBrowser')] },
  ];
}

export const DISPLAY = fixedPage('App', 'display', 'Alerts and display', 'How the pages tell you that work needs you, how they show conversations, their background image, and embedded browser tabs.', displayFields, ['alerts']);
