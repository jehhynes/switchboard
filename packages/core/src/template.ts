import { contractLines } from './reports.js';
import type { ReportTool } from './reports.js';
import type { Registry } from './registry.js';
import type { Provider } from './settings.js';
import type { FocusPage } from './playbook.js';

export type TemplateResult = { text: string } | { error: string };

/** The variables a playbook template or `setupPrompt` can use. */
export const TEMPLATE_VARIABLES = [
  'ticket.source',
  'ticket.sourceKey',
  'ticket.ref',
  'ticket.repo',
  'ticket.number',
  'ticket.title',
  'ticket.url',
  'ticket.context',
  'session.id',
  'report',
] as const;

export type TemplateVariable = (typeof TEMPLATE_VARIABLES)[number];

/** The variables a triage playbook's classifier instructions can use. */
export const TRIAGE_VARIABLES = ['playbooks'] as const;

const VARIABLE = /\{\{\s*([A-Za-z][\w.]*)\s*\}\}/g;

/** Why a template would fail to render, or null. */
export function templateError(template: string, variables: readonly string[] = TEMPLATE_VARIABLES): string | null {
  const unknown = new Set([...template.matchAll(VARIABLE)].map((match) => match[1]!).filter((name) => !variables.includes(name)));

  return unknown.size > 0 ? `Unknown template variable: ${[...unknown].join(', ')}.` : null;
}
const SESSION_ID = /\{\{\s*session\.id\s*\}\}/g;

/** Replaces `{{name}}` with `values[name]`. An unknown variable fails the whole render. Values are not re-scanned. */
export function render(template: string, values: Readonly<Record<string, string>>): TemplateResult {
  const unknown = new Set<string>();
  const text = template.replace(VARIABLE, (match, name: string) => {
    const value = values[name];

    if (value === undefined) {
      unknown.add(name);
      return match;
    }

    return value;
  });

  return unknown.size > 0 ? { error: `Unknown template variable: ${[...unknown].join(', ')}.` } : { text };
}

/** Renders a playbook template, leaving `{{session.id}}` for {@link sessionPrompt}, which knows the new session's ID. */
export function renderTaskPrompt(template: string, values: Readonly<Record<string, string>>): TemplateResult {
  return render(template, { ...values, 'session.id': '{{session.id}}' });
}

export interface PlaybookChoice {
  name: string;
  description: string;
  /** The page the playbook's work is done on, named beside it so triage chooses a comment there (PRD R79). */
  focus: FocusPage | null;
}

const PAGE_NAMES: Record<FocusPage, string> = { ticket: 'ticket', pr: 'pull request' };

const PLAYBOOKS = /\{\{\s*playbooks\s*\}\}/;

/**
 * The classifier's instructions: the triage playbook with `{{playbooks}}` replaced by the choices as `- name: description` lines,
 * or, when it has no `{{playbooks}}`, with the choices appended under "Choose one playbook:".
 */
export function triagePrompt(template: string, choices: readonly PlaybookChoice[]): TemplateResult {
  const error = templateError(template, TRIAGE_VARIABLES);

  if (error !== null) {
    return { error };
  }

  const list = choices.map((choice) => `- ${choice.name}: ${choice.description}${choice.focus === null ? '' : ` (page: ${PAGE_NAMES[choice.focus]})`}`).join('\n');

  return PLAYBOOKS.test(template) ? render(template, { playbooks: list }) : { text: `${template.trimEnd()}\n\nChoose one playbook:\n${list}` };
}

/**
 * The report contract, which the session gets as appended system prompt and again after each compaction, because a skill does not
 * know its session ID or the report commands. It lists only the reports the session may send (PRD R23).
 */
export function sessionContract(sessionId: string, report: string, reports: readonly string[], provider: Provider, tools: Registry<ReportTool>): string {
  const lines = contractLines(tools, reports);
  const finish = reports.includes('done') || reports.includes('approval') ? '' : '\n\nWhen the work is finished, end your turn; the operator reviews it.';
  // A background Codex run cannot wait on the operator mid-turn, so it reports its question and ends its turn (mechanics M31).
  const ask = provider === 'codex'
    ? 'Ask the operator only with the question report. Do not write a file for a question.'
    : "When you need the operator's answer or choice, or cannot continue without them, ask. Do not report or write a file for a question.";

  return `Report to Switchboard with these commands:
${lines.join('\n')}${finish}

${ask}`
    .replaceAll('{{report}}', report)
    .replace(SESSION_ID, sessionId);
}

/**
 * The first message of one session: the task prompt with its session ID filled in, then the operator's guidance from Start (PRD R77).
 * The guidance follows the prompt after a blank line, so a leading `/<skill>` still runs the skill, and is not rendered.
 */
export function sessionPrompt(taskPrompt: string, sessionId: string, guidance: string | null = null): string {
  const prompt = taskPrompt.trimEnd().replace(SESSION_ID, sessionId);

  return guidance === null ? prompt : `${prompt}\n\n${guidance}`;
}
