import type { SourceField } from '@switchboard/core';

export interface ZohoConfig {
  /** Prints a Desk access token on stdout, such as a runner script. Switchboard never reads the credentials. */
  tokenCommand: string;
  apiBase: string;
  orgId: string;
  /** The operator's Zoho agent ID. */
  agentId: string;
  /** The custom field, such as `cf_tier`, whose value puts an Open ticket in scope. */
  scopeField: string;
  scopeValue: string;
  /** The scope field's name in ticket history, such as `Escalation`; empty, only a change to the current status counts as entering scope. */
  scopeHistoryField: string;
  /** Teams whose members' hold on a ticket is not a claim, so it stays in the pool. */
  poolTeams: string[];
  /** Automations and queues: holding a ticket is not a claim. */
  automationAgentIds: string[];
  /** Custom fields the triage context shows. */
  contextFields: string[];
  /** History fields whose changes the triage context shows. */
  historyFields: string[];
  maxPages: number;
}

/** The `key` is the setting an error names, under `sources.<name>`. */
export type ConfigResult = { config: ZohoConfig } | { error: string; key: string };

/** A Zoho Desk source's settings, in the order the Settings editor shows them. */
export const ZOHO_FIELDS: readonly SourceField[] = [
  { key: 'orgId', label: 'Organization ID', type: 'text' },
  { key: 'agentId', label: 'Agent ID', type: 'text', help: 'Your Zoho agent ID.' },
  { key: 'tokenCommand', label: 'Token command', type: 'text', help: 'Prints a Desk access token. Runs in Git Bash.' },
  { key: 'scopeField', label: 'Scope field', type: 'text', help: 'The custom field whose value puts an Open ticket in scope.' },
  { key: 'scopeValue', label: 'Scope value', type: 'text', help: 'The value that puts a ticket in scope.' },
  { key: 'poolTeams', label: 'Pool teams', type: 'list', help: 'One per line. A ticket held by a member of one of these teams stays in the pool.' },
  { key: 'scopeHistoryField', label: 'Scope history field', type: 'text', help: 'The scope field’s name in ticket history. Empty, only a change to Open counts.', advanced: true },
  { key: 'automationAgentIds', label: 'Automation agent IDs', type: 'list', help: 'One per line. Agents whose hold on a ticket is not a claim.', advanced: true },
  { key: 'contextFields', label: 'Context fields', type: 'list', help: 'One per line. Custom fields triage sees. Empty, the scope field.', advanced: true },
  { key: 'historyFields', label: 'History fields', type: 'list', help: 'One per line. History fields whose changes triage sees.', default: ['Status', 'Case Owner', 'Team'], advanced: true },
  { key: 'apiBase', label: 'API base', type: 'text', default: 'https://desk.zoho.com/api/v1', advanced: true },
  { key: 'maxPages', label: 'Page limit', type: 'integer', help: 'A poll that needs more pages fails.', default: 20, advanced: true },
];

const KEYS = new Set(ZOHO_FIELDS.map((field) => field.key));
const DEFAULTS: Readonly<Record<string, unknown>> = Object.fromEntries(ZOHO_FIELDS.flatMap((field) => (field.default === undefined ? [] : [[field.key, field.default]])));

/** Keys renamed when scope stopped having built-in values. */
const RENAMED: Record<string, string> = { escalationField: 'scopeField', escalationValue: 'scopeValue' };

const ID = /^\d+$/;

const strings = (value: unknown, pattern = /./): value is string[] => Array.isArray(value) && value.every((entry) => typeof entry === 'string' && pattern.test(entry));

/** Reads the Zoho keys of the source `name`. IDs are strings, because 19-digit numbers do not fit a JavaScript number. */
export function parseZohoConfig(options: Record<string, unknown>, name = 'zoho'): ConfigResult {
  const path = `sources.${name}`;
  const issue = (key: string, message: string): ConfigResult => ({ error: `${path}.${message}`, key });
  const renamed = Object.keys(options).find((key) => RENAMED[key] !== undefined);

  if (renamed !== undefined) {
    return issue(renamed, `${renamed} is now ${RENAMED[renamed]}.`);
  }

  const unknown = Object.keys(options).filter((key) => !KEYS.has(key));

  if (unknown.length > 0) {
    return issue(unknown[0]!, `${unknown[0]} is not a setting.`);
  }

  const {
    tokenCommand,
    apiBase = DEFAULTS['apiBase'],
    orgId,
    agentId,
    scopeField,
    scopeValue,
    scopeHistoryField = '',
    poolTeams = [],
    automationAgentIds = [],
    contextFields,
    historyFields = DEFAULTS['historyFields'],
    maxPages = DEFAULTS['maxPages'],
  } = options;

  if (typeof orgId !== 'string' || !ID.test(orgId)) {
    return issue('orgId', 'orgId must be set to the Desk organization ID, as a string.');
  }

  if (typeof agentId !== 'string' || !ID.test(agentId)) {
    return issue('agentId', 'agentId must be set to your Zoho agent ID, as a string.');
  }

  for (const [key, value] of Object.entries({ tokenCommand, apiBase, scopeField, scopeValue })) {
    if (typeof value !== 'string' || value === '') {
      return issue(key, `${key} must be a non-empty string.`);
    }
  }

  if (typeof scopeHistoryField !== 'string') {
    return issue('scopeHistoryField', 'scopeHistoryField must be a string.');
  }

  if (!strings(automationAgentIds, ID)) {
    return issue('automationAgentIds', 'automationAgentIds must list agent IDs as strings.');
  }

  for (const [key, value] of Object.entries({ poolTeams, contextFields: contextFields ?? [], historyFields })) {
    if (!strings(value)) {
      return issue(key, `${key} must list names as non-empty strings.`);
    }
  }

  if (typeof maxPages !== 'number' || !Number.isInteger(maxPages) || maxPages < 1) {
    return issue('maxPages', 'maxPages must be a whole number of at least 1.');
  }

  const history = historyFields as string[];

  return {
    config: {
      tokenCommand: tokenCommand as string,
      apiBase: (apiBase as string).replace(/\/+$/, ''),
      orgId,
      agentId,
      scopeField: scopeField as string,
      scopeValue: scopeValue as string,
      scopeHistoryField,
      poolTeams: poolTeams as string[],
      automationAgentIds,
      contextFields: (contextFields as string[] | undefined) ?? [scopeField as string],
      // The scope field's own changes always show, since they are how a ticket entered scope.
      historyFields: scopeHistoryField === '' || history.includes(scopeHistoryField) ? history : [scopeHistoryField, ...history],
      maxPages,
    },
  };
}
