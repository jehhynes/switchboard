import { SESSIONS_FIELDS, WEB_FIELDS } from '@switchboard/domain/settings/sections';
import { type Section, declaredAt, providerFields } from '../fields.js';
import type { EditorState } from '../settingsModel.js';
import { fixedPage } from '../settingsPage.js';

/** The Advanced page: experiments, the programs Switchboard runs, a developer's setting, and where settings.json is. */
function advancedFields(state: EditorState): Section[] {
  return [
    { heading: 'Experiments', fields: [...providerFields(state, 'experiments'), declaredAt(WEB_FIELDS, 'web', 'iframeBrowser')] },
    { heading: 'Programs', fields: [...providerFields(state, 'programs'), declaredAt(SESSIONS_FIELDS, 'sessions', 'nodePath'), declaredAt(SESSIONS_FIELDS, 'sessions', 'installHooks')] },
    { heading: 'Settings file', block: 'file', fields: [] },
  ];
}

export const ADVANCED = fixedPage('App', 'advanced', 'Advanced', 'Experiments, the programs Switchboard runs, and where settings.json is.', advancedFields, ['web']);

/** Where settings.json and the config folder are, which the server keeps outside settings.json (architecture.md § Config folder). */
export function FileBlock({ state }: { state: EditorState }) {
  return (
    <>
      <div class="settings-row action" data-key="settings-file">
        <div class="settings-caption">
          <span class="settings-label">settings.json</span>
          <p class="settings-help settings-file">{state.config.settings.path}</p>
        </div>
      </div>
      <div class="settings-row action" data-key="settings-config-folder">
        <div class="settings-caption">
          <span class="settings-label">Config folder</span>
          <p class="settings-help settings-file">{state.config.configDir}</p>
          <p class="settings-help">Change it with server.js config set configDir &lt;folder&gt;; Settings then reads the new folder.</p>
        </div>
      </div>
    </>
  );
}
