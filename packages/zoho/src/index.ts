import type { Source, SourcePlugin, SourcePluginContext, SourceSettings } from '@switchboard/core';
import { parseZohoConfig, ZOHO_FIELDS } from './config.js';
import { commandToken, deskClient } from './desk.js';
import { ZohoSource } from './source.js';

export * from './config.js';
export * from './desk.js';
export * from './source.js';
export * from './text.js';

/** The Zoho Desk source `name`, or why its settings are incomplete. The context's `bash` runs the token command. */
export function zohoSource(name: string, settings: SourceSettings, context: SourcePluginContext): { source: Source } | { error: string } {
  const parsed = parseZohoConfig(settings.options, name);

  return 'error' in parsed ? parsed : { source: new ZohoSource(parsed.config, deskClient(parsed.config, commandToken(parsed.config.tokenCommand, context.bash)), Date.now, name, context.findLinks) };
}

/** Zoho Desk's green, for each theme, which its outline and its ticket key pills take; darker in light, to keep a mark's 3:1 on the selected row. */
const ZOHO_COLOR = { dark: '#089949', light: '#07803c' };

export const zohoPlugin: SourcePlugin = {
  kind: 'zoho',
  label: 'Zoho Desk',
  icon: {
    viewBox: '11 2 28 35',
    path: 'M12 36 L15 18 Q15.3 16 17.5 16 L29.5 16 Q31 16 31.2 14.5 L31.6 11.6 Q31.7 10.4 30.5 10.1 Q29 9.7 29 8.4 L29 5 Q29 3 31 3 L35.5 3 Q37.5 3 37.5 5 L37.5 17.5 L25 24.5 L20 20.5 M35.6 24 L34.6 30.5 Q34.3 32 32.6 32 L17.5 32L12 36',
    color: ZOHO_COLOR,
    outline: true,
    keyColor: ZOHO_COLOR,
  },
  fields: ZOHO_FIELDS,
  optionsError: (options, name) => {
    const parsed = parseZohoConfig(options, name);

    return 'error' in parsed ? { key: parsed.key, message: parsed.error } : null;
  },
  create: zohoSource,
};
