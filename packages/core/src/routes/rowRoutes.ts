// The page's routes for a list row (architecture.md § Web page): the hub's row controls on the selected work item or a pool ticket, a drag in
// Ready for review, Open in VS Code, a link opened in the default browser and Copy's drafted text. Each refuses 409 with the hub's reason.
import { COMMAND_MS, MAX_MESSAGE_CHARS, PAGE_COMMAND_PATH } from './route.js';
import type { Route } from './route.js';
import { absentOr, expecting, integerSchema, isObject, nullOr, numberSchema, objectOf, oneOf, opIdSchema, stringSchema, textUpTo, trueSchema } from './schema.js';
import type { Schema } from './schema.js';

/** The longest text a control's input takes from the page, such as an edited prompt. */
export const MAX_INPUT_CHARS = 100_000;

/** A command's answer once the hub did it. */
const done = objectOf<{ done: true }>({ done: trueSchema });

/**
 * The IDs of the row controls the page runs with `row-action` and `pool-action`, one per control; a control's label and icon are presentation
 * and may change, its ID may not. A pool ticket's Start is `start`, its pick.
 */
export const ROW_ACTION_IDS = ['start', 'start-with-guidance', 'start-with-prompt', 'approve', 'stop', 'retry', 'mark-done', 'reopen', 'snooze', 'unsnooze', 'comment', 'move-to-top', 'move-up', 'move-down', 'reset-position', 'delete', 'triage-again'] as const;
export type RowActionId = (typeof ROW_ACTION_IDS)[number];

/**
 * Which control the page runs: its ID, or for a page from before IDs its label, which the hub still matches. A body with an `id` is read by it
 * alone.
 */
export type ControlName = { id: RowActionId } | { label: string };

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

const idSchema = oneOf(...ROW_ACTION_IDS);

/** `fields`, with the control the body names by `id`, else by `label`; refused when it names none or an ID outside `ROW_ACTION_IDS`. */
function naming<T extends object>(fields: Schema<T>): Schema<T & ControlName> {
  return {
    parse: (value) => {
      const parsed = fields.parse(value);
      const { id, label } = isObject(value) ? value : {};

      if ('error' in parsed) {
        return parsed;
      }

      if (id !== undefined) {
        const one = idSchema.parse(id);

        return 'error' in one ? { error: `id: ${one.error}` } : { value: { ...parsed.value, id: one.value } };
      }

      return typeof label === 'string' ? { value: { ...parsed.value, label } } : { error: 'Expected the id or label of a control.' };
    },
  };
}

export type RowAction = RowControl & ControlName & { scopeGen: number; opId: string; workItemId: number };

/**
 * One of the hub's row controls on the page's selected work item, rechecked against its row when it runs. 403 outside the page's scope, 409 for
 * a stale `scopeGen`, 409 `not-offered` for a control the row does not offer now, and 409 with the flow's refusal. A repeated `opId` answers the
 * first result.
 */
export const ROW_ACTION: Route<RowAction, { done: true }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}row-action`,
  input: expecting('Expected {window, scopeGen, opId, workItemId, id, until?, comment?, text?, choice?}.', naming(objectOf<RowControl & { scopeGen: number; opId: string; workItemId: number }>({ scopeGen: numberSchema, opId: opIdSchema, workItemId: integerSchema, ...control }))),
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
  input: expecting('Expected {window, opId, ticketId, id, until?, comment?, text?, choice?}.', naming(objectOf<RowControl & { opId: string; ticketId: number }>({ opId: opIdSchema, ticketId: integerSchema, ...control }))),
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
  input: expecting('Expected {window, opId, workItemId, after}.', objectOf<RowMove>({ opId: opIdSchema, workItemId: integerSchema, after: nullOr(integerSchema) })),
  response: done,
  access: { localOnly: false },
  timeoutMs: COMMAND_MS,
};

export type RowCommand = { scopeGen: number; opId: string; workItemId: number; label: string };

/**
 * Open in VS Code on the page's selected work item, which the hub starts VS Code for on this computer; refused as `row-action` is. A repeated
 * `opId` answers the first result, waiting for it while VS Code starts.
 */
export const ROW_COMMAND: Route<RowCommand, { done: true }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}row-command`,
  input: expecting('Expected {window, scopeGen, opId, workItemId, label}.', objectOf<RowCommand>({ scopeGen: numberSchema, opId: opIdSchema, workItemId: integerSchema, label: stringSchema })),
  response: done,
  access: { localOnly: true },
  timeoutMs: COMMAND_MS,
};

/** A row's ticket URL or link, the row named by its work item or, for a pool ticket, its ticket. */
export type RowOpen = { opId: string; url: string } & ({ workItemId: number } | { ticketId: number });

const ROW_OPEN_EXPECTED = 'Expected {window, opId, workItemId or ticketId, url}.';

/**
 * The installed page's link, opened by the hub in this computer's default browser, for any work item or pool ticket the page lists, since its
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

/** The drafted text Copy offers on the page's selected work item, by its label; it only reads. Refused as `row-action` is, also when the page moved during the read. */
export const ROW_PASTE: Route<RowPaste, { text: string }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}row-paste`,
  input: expecting('Expected {window, scopeGen, workItemId, label}.', objectOf<RowPaste>({ scopeGen: numberSchema, workItemId: integerSchema, label: stringSchema })),
  response: objectOf<{ text: string }>({ text: stringSchema }),
  access: { localOnly: false },
  timeoutMs: COMMAND_MS,
};
