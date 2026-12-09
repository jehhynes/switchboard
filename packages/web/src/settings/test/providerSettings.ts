import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { ProviderSettings } from '@switchboard/shared/routes/settingsRoutes';

/** Claude's and Codex's settings as the server sends them from their declarations; the server's tests check it. */
export const PROVIDER_SETTINGS = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures/providerSettings.json'), 'utf8')) as Record<string, ProviderSettings>;

/** The providers' settings with the permission modes a test offers, by provider. */
export function providerSettings(modes: Record<string, string[]>): Record<string, ProviderSettings> {
  return Object.fromEntries(
    Object.entries(PROVIDER_SETTINGS).map(([id, settings]) => {
      const own = modes[id];

      return [id, own === undefined ? settings : { ...settings, permissionModes: own, fields: settings.fields.map((field) => (field.key === settings.launch.permissionMode ? { ...field, options: own } : field)) }];
    }),
  );
}
