// The page's routes for a list row (architecture.md § Web page): the server's row controls on the selected work item or a pool ticket, a drag in
// Ready for review, Open in VS Code, a link opened in the default browser and Copy's drafted text. Each refuses 409 with the server's reason.
import { COMMAND_MS, MAX_MESSAGE_CHARS, PAGE_COMMAND_PATH } from './route.js';
import type { Route } from './route.js';
import type { Schema } from './schema.js';
import { absentOr, expecting, integerSchema, isObject, nullOr, numberSchema, objectOf, opIdSchema, stringSchema, textUpTo, trueSchema } from './schema.js';

/** The longest text a control's input takes from the page, such as an edited prompt. */
export const MAX_INPUT_CHARS = 100_000;

/** A command's answer once the server did it. */
const done = objectOf<{ done: true }>({ done: trueSchema });

/**
 * A work item action's ID, which the page runs it by with `row-action` and `pool-action`: lowercase letters, digits and hyphens. The server
 * registers the actions, so the route takes any such ID and the server refuses one the row does not offer. A label and icon are presentation and
 * may change; an ID may not.
 */
export const actionIdSchema: Schema<string> = { parse: (value) => (typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(value) ? { value } : { error: 'Expected an action ID.' }) };

/** Which action the page runs, by its ID. */
export type ControlName = { id: string };

/** Snooze's wake time and comment and the text and choice a control with an input asks for. */
export type RowControl = {
  until?: number | null;
  comment?: string | null;
  text?: string | null;
  choice?: string | null;
};

const control = {
  until: absentOr(nullOr(numberSchema)),
  comment: absentOr(nullOr(textUpTo(MAX_MESSAGE_CHARS))),
  text: absentOr(nullOr(textUpTo(MAX_INPUT_CHARS))),
  choice: absentOr(nullOr(stringSchema)),
};

export type RowAction = RowControl & ControlName & { scopeGen: number; opId: string; workItemId: number };

/**
 * One of the server's row controls on the page's selected work item, rechecked against its row when it runs. 403 outside the page's scope, 409 for
 * a stale `scopeGen`, 409 `not-offered` for a control the row does not offer now, and 409 with the flow's refusal. A repeated `opId` answers the
 * first result.
 */
export const ROW_ACTION: Route<RowAction, { done: true }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}row-action`,
  input: expecting('Expected {pageKey, scopeGen, opId, workItemId, id, until?, comment?, text?, choice?}.', objectOf<RowAction>({ scopeGen: numberSchema, opId: opIdSchema, workItemId: integerSchema, id: actionIdSchema, ...control })),
  response: done,
  access: { localOnly: false },
  timeoutMs: COMMAND_MS,
};

export type PoolAction = RowControl & ControlName & { opId: string; ticketId: number };

/**
 * One of a pool ticket's row controls (Start, Start with guidance…, Triage again, Snooze…, Unsnooze), for any pool ticket the page lists, since
 * a pool ticket has no conversation to select; rechecked against its row when it runs, and refused as `row-action` is. A repeated `opId`
 * answers the first result.
 */
export const POOL_ACTION: Route<PoolAction, { done: true }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}pool-action`,
  input: expecting('Expected {pageKey, opId, ticketId, id, until?, comment?, text?, choice?}.', objectOf<PoolAction>({ opId: opIdSchema, ticketId: integerSchema, id: actionIdSchema, ...control })),
  response: done,
  access: { localOnly: false },
  timeoutMs: COMMAND_MS,
};

export type RowMove = { opId: string; workItemId: number; after: number | null };

/**
 * A drag of a Ready for review row to after the work item `after`, or first when null (PRD R73), for any row the page lists, since a drag
 * selects no row. A repeated `opId` answers the first result.
 */
export const ROW_MOVE: Route<RowMove, { done: true }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}row-move`,
  input: expecting('Expected {pageKey, opId, workItemId, after}.', objectOf<RowMove>({ opId: opIdSchema, workItemId: integerSchema, after: nullOr(integerSchema) })),
  response: done,
  access: { localOnly: false },
  timeoutMs: COMMAND_MS,
};

export type RowCommand = { scopeGen: number; opId: string; workItemId: number };

/**
 * Open in VS Code on the page's selected work item, which the server starts VS Code for on this computer; refused as `row-action` is. A repeated
 * `opId` answers the first result, waiting for it while VS Code starts. The route names the open, so the body names no control; a `label` an
 * earlier page sends is ignored.
 */
export const ROW_COMMAND: Route<RowCommand, { done: true }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}row-command`,
  input: expecting('Expected {pageKey, scopeGen, opId, workItemId}.', objectOf<RowCommand>({ scopeGen: numberSchema, opId: opIdSchema, workItemId: integerSchema })),
  response: done,
  access: { localOnly: true },
  timeoutMs: COMMAND_MS,
};

/** A row's ticket URL or link, the row named by its work item or, for a pool ticket, its ticket. */
export type RowOpen = { opId: string; url: string } & ({ workItemId: number } | { ticketId: number });

const ROW_OPEN_EXPECTED = 'Expected {pageKey, opId, workItemId or ticketId, url}.';

/**
 * The installed page's link, opened by the server in this computer's default browser, for any work item or pool ticket the page lists, since its
 * list already holds every row's links; 409 for a URL the row no longer holds. A repeated `opId` answers the first result.
 */
export const ROW_OPEN: Route<RowOpen, { opened: true }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}row-open`,
  input: {
    parse: (value) => {
      const { opId, url, workItemId, ticketId }: Record<string, unknown> = isObject(value) ? value : {};

      // Exactly one of the two names the row.
      if ('error' in opIdSchema.parse(opId) || typeof url !== 'string' || Number.isInteger(workItemId) === Number.isInteger(ticketId)) {
        return { error: ROW_OPEN_EXPECTED };
      }

      return { value: Number.isInteger(workItemId) ? { opId: opId as string, url, workItemId: workItemId as number } : { opId: opId as string, url, ticketId: ticketId as number } };
    },
  },
  response: objectOf<{ opened: true }>({ opened: trueSchema }),
  access: { localOnly: true },
  timeoutMs: COMMAND_MS,
};

export type RowPaste = { scopeGen: number; workItemId: number; label: string };

/**
 * The drafted text Copy offers on the page's selected work item, by the label the session reported it under (`paste --label`), which names one
 * draft of the work item; it only reads. Refused as `row-action` is, also when the page moved during the read.
 */
export const ROW_PASTE: Route<RowPaste, { text: string }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}row-paste`,
  input: expecting('Expected {pageKey, scopeGen, workItemId, label}.', objectOf<RowPaste>({ scopeGen: numberSchema, workItemId: integerSchema, label: stringSchema })),
  response: objectOf<{ text: string }>({ text: stringSchema }),
  access: { localOnly: false },
  timeoutMs: COMMAND_MS,
};
