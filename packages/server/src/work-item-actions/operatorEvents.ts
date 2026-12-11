// The check of an operator event a work item action sends to the flow, from what the page's row action filled in.
import type { FlowEvent } from '../flow/flow.js';
import type { RowOperatorEvent } from '../read-model/rows.js';

/** Operator events a page's row controls may post. */
const OPERATOR_EVENTS = new Set(['adhoc', 'run-schedule', 'start', 'approve', 'mark-done', 'reopen', 'retry', 'stop', 'delete', 'pick', 'retriage-pool', 'snooze', 'restore', 'comment', 'customize']);

/** An operator event from a page's row control. The core validates its target and refuses what does not apply; a snooze names its wake time or null. */
export function parseAction(body: RowOperatorEvent | Extract<FlowEvent, { type: 'adhoc' }> | Extract<FlowEvent, { type: 'run-schedule' }>): FlowEvent | null {
  if (typeof body !== 'object' || body === null || Array.isArray(body) || !OPERATOR_EVENTS.has(String(body['type']))) {
    return null;
  }

  if (body['type'] === 'snooze' && body['until'] !== null && !Number.isFinite(body['until'])) {
    return null;
  }

  if (body['type'] === 'comment') {
    const { workItemId, text } = body;

    return Number.isInteger(workItemId) && typeof text === 'string' ? { type: 'comment', workItemId, text } : null;
  }

  if (body['type'] === 'customize') {
    const { workItemId, name, icon, color, pinned } = body;
    const optionalText = (value: unknown): boolean => value === undefined || value === null || typeof value === 'string';

    return Number.isInteger(workItemId) && optionalText(name) && optionalText(icon) && optionalText(color) && (pinned === undefined || typeof pinned === 'boolean')
      ? { type: 'customize', workItemId, ...(name === undefined ? {} : { name }), ...(icon === undefined ? {} : { icon }), ...(color === undefined ? {} : { color }), ...(pinned === undefined ? {} : { pinned }) }
      : null;
  }

  if ((body['type'] === 'start' || body['type'] === 'pick') && ((body['guidance'] != null && typeof body['guidance'] !== 'string') || (body['playbook'] != null && typeof body['playbook'] !== 'string') || ('prompt' in body && body.prompt != null && typeof body.prompt !== 'string'))) {
    return null;
  }

  if (body['type'] === 'run-schedule') {
    return typeof body['name'] === 'string' ? { type: 'run-schedule', name: body['name'] } : null;
  }

  if (body.type === 'snooze') {
    return body.until === undefined ? null : { ...body, until: body.until };
  }

  return body;
}
