import type { Issue } from '@switchboard/shared/routes/settingsRoutes';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { providerSettings } from './providerSettings.js';

/** GitHub's and Zoho's settings as the server sends them from their plugins' declarations; the server's tests check it. */
export const SOURCE_FIELDS = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures/sourceFields.json'), 'utf8')) as Record<string, unknown[]>;

/** A file error at `path`. */
export const issue = (path: string, message: string): Issue => ({ path, message, scope: 'file' });

export const config = (value: unknown, patch: Record<string, unknown> = {}) => ({
  settings: { path: 'C:/home/.switchboard/settings.json', version: 'v1', value, error: null },
  providerSettings: providerSettings({ claude: ['default', 'auto', 'plan', 'bypassPermissions'], codex: ['default', 'bypassPermissions'] }),
  providers: ['claude', 'codex'],
  providerLabels: { claude: 'Claude', codex: 'Codex' },
  templateVariables: ['ticket.title'],
  sourceKinds: ['github', 'zoho', 'forum'],
  sourceLabels: { github: 'GitHub', zoho: 'Zoho Desk', forum: 'Forum' },
  sourceFields: SOURCE_FIELDS,
  inUse: {},
  enabled: {},
  configDir: 'C:/home/.switchboard',
  ...patch,
});
