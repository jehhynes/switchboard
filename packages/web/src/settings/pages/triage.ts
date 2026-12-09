import { TRIAGE_FIELDS } from '@switchboard/domain/settings/sections';
import { type Section, declaredAt } from '../fields.js';
import { fixedPage } from '../settingsPage.js';

/** The Triage page: the classifier that chooses each new ticket's playbook. */
function triageFields(): Section[] {
  return [
    { heading: 'Classifier', fields: [declaredAt(TRIAGE_FIELDS, 'triage', 'model'), declaredAt(TRIAGE_FIELDS, 'triage', 'concurrency')] },
    { heading: 'Advanced', advanced: true, fields: [declaredAt(TRIAGE_FIELDS, 'triage', 'timeoutSeconds')] },
  ];
}

export const TRIAGE = fixedPage('Work', 'triage', 'Triage', 'How Switchboard chooses a playbook for each new ticket.', triageFields, ['triage']);
