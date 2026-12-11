import { SESSIONS_FIELDS } from '@volant/domain/settings/sections';
import { type Section, declaredAt, defaultProvider, providerFields, providerName } from '../fields.js';
import type { EditorState } from '../settingsModel.js';
import { fixedPage } from '../settingsPage.js';

/** The page Settings opens on, and shows after a page's own entry is removed. */
export const SESSIONS_PAGE = 'sessions';

/** The Sessions page: how playbook and ad-hoc sessions run, by default and for each agent. */
function sessionsFields(state: EditorState): Section[] {
  const providers = state.config.providers.map((provider) => ({ value: provider, label: providerName(state, provider) }));
  const fallback = defaultProvider(state);

  return [
    {
      heading: 'All agents',
      fields: [
        { ...declaredAt(SESSIONS_FIELDS, 'sessions', 'provider'), ...(fallback === undefined ? {} : { placeholder: fallback }), options: providers },
        declaredAt(SESSIONS_FIELDS, 'sessions', 'concurrency'),
        declaredAt(SESSIONS_FIELDS, 'sessions', 'autoStart'),
      ],
    },
    ...state.config.providers.map((provider) => ({ heading: providerName(state, provider), fields: providerFields(state, 'card', provider) })),
  ];
}

export const SESSIONS = fixedPage('Work', SESSIONS_PAGE, 'Sessions', 'How playbook and ad-hoc sessions run. A playbook can set its own agent, model and permission mode.', sessionsFields, ['sessions']);
