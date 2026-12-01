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

export const zohoPlugin: SourcePlugin = {
  kind: 'zoho',
  label: 'Zoho Desk',
  fields: ZOHO_FIELDS,
  optionsError: (options, name) => {
    const parsed = parseZohoConfig(options, name);

    return 'error' in parsed ? { key: parsed.key, message: parsed.error } : null;
  },
  create: zohoSource,
};
