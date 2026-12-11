// The page's routes for a list row: the server's row controls on the selected work item or a pool ticket, a drag in
// Ready for review, Open in VS Code and a link opened in the default browser. Each refuses 409 with the server's reason.
import { COMMAND_MS, PAGE_COMMAND_PATH } from './route.js';
import type { Route } from './route.js';
import type { Schema } from './schema.js';
import type { IconShapes, TileColor } from '../list/workLook.js';
import { absentOr, booleanSchema, expecting, integerSchema, isObject, nullOr, numberSchema, objectOf, opIdSchema, stringSchema, textUpTo, trueSchema } from './schema.js';

/** The longest text a control's input takes from the page, such as an edited prompt. */
export const MAX_INPUT_CHARS = 100_000;
/** The longest icon or colour name a control takes. */
const MAX_ICON_NAME_CHARS = 100;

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

/** Snooze's wake time, the text and choice a control with an input asks for, and Customize's icon, colour and pin. */
export type RowControl = {
  until?: number | null;
  text?: string | null;
  choice?: string | null;
  icon?: string | null;
  color?: string | null;
  pinned?: boolean | null;
};

const control = {
  until: absentOr(nullOr(numberSchema)),
  text: absentOr(nullOr(textUpTo(MAX_INPUT_CHARS))),
  choice: absentOr(nullOr(stringSchema)),
  icon: absentOr(nullOr(textUpTo(MAX_ICON_NAME_CHARS))),
  color: absentOr(nullOr(textUpTo(MAX_ICON_NAME_CHARS))),
  pinned: absentOr(nullOr(booleanSchema)),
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
  input: expecting('Expected {pageKey, scopeGen, opId, workItemId, id, until?, text?, choice?, icon?, color?, pinned?}.', objectOf<RowAction>({ scopeGen: numberSchema, opId: opIdSchema, workItemId: integerSchema, id: actionIdSchema, ...control })),
  response: done,
  access: { localOnly: false, scope: 'work-item' },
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
  input: expecting('Expected {pageKey, opId, ticketId, id, until?, text?, choice?, icon?, color?, pinned?}.', objectOf<PoolAction>({ opId: opIdSchema, ticketId: integerSchema, id: actionIdSchema, ...control })),
  response: done,
  access: { localOnly: false, scope: 'page' },
  timeoutMs: COMMAND_MS,
};

export type RowCommand = { scopeGen: number; opId: string; workItemId: number };

/**
 * Open in VS Code on the page's selected work item, which the server starts VS Code for on this computer; refused as `row-action` is. A repeated
 * `opId` answers the first result, waiting for it while VS Code starts.
 */
export const ROW_COMMAND: Route<RowCommand, { done: true }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}row-command`,
  input: expecting('Expected {pageKey, scopeGen, opId, workItemId}.', objectOf<RowCommand>({ scopeGen: numberSchema, opId: opIdSchema, workItemId: integerSchema })),
  response: done,
  access: { localOnly: true, scope: 'work-item' },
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
  access: { localOnly: true, scope: 'page' },
  timeoutMs: COMMAND_MS,
};

/** One of a row's work item actions on the page (the server's `pageActions.ts` builds it), run with `row-action` by its ID; its label is presentation. */
export interface PageAction {
  readonly id: string;
  readonly label: string;
  /** Its codicon's name. */
  readonly icon: string;
  /** Its group in the row menu, which draws a separator between groups. */
  readonly group: 'main' | 'work' | 'state' | 'notes' | 'asking';
  /** What the page asks before it runs the action; null to run it at once. */
  readonly form: PageForm | null;
}

/**
 * A field of an action's form, sent as `key` with the action: the form's main text box, which its question names, or `label` when given, and
 * Ctrl+Enter sends; a one-line main text box of at most `max` characters, which Enter sends, with its `label` over it when the form has other
 * fields; a choice; a wake time, a day from now, a picked date or none; Continue on another provider…'s provider and model, whose choices and
 * sizes the page asks `handoff-preview` for and which it sends with `handoff` instead of `row-action`; a work item icon by its name, or null for
 * none, with its shapes to draw it before the icon set loads; a tile colour (`TILE_COLORS`), or null for none; or a check box. Each kind but the
 * two text boxes, and the two choices, has its own key, which `row-action` takes (`RowControl`), so a form holds at most one text box, one
 * choice and one of each other kind.
 */
export type FormField =
  | { readonly kind: 'text'; readonly key: 'text'; readonly text: string | null; readonly label?: string }
  | { readonly kind: 'line'; readonly key: 'text'; readonly text: string; readonly max: number; readonly label?: string; readonly note?: string }
  | { readonly kind: 'choice'; readonly key: 'choice'; readonly label: string; readonly value: string; readonly values: readonly string[] }
  | { readonly kind: 'wake'; readonly key: 'until'; readonly label: string }
  | { readonly kind: 'handoff'; readonly key: 'choice'; readonly label: string }
  | { readonly kind: 'icon'; readonly key: 'icon'; readonly label: string; readonly value: string | null; readonly shapes: IconShapes | null }
  | { readonly kind: 'color'; readonly key: 'color'; readonly label: string; readonly value: TileColor | null }
  | { readonly kind: 'check'; readonly key: 'pinned'; readonly label: string; readonly value: boolean };

/** An action's form: its question over a subtitle or a detail, its fields, and the button that goes ahead; without fields, a confirmation. */
export interface PageForm {
  readonly question: string;
  readonly subtitle: string | null;
  readonly detail: string | null;
  readonly action: string;
  /** Whether the action cannot be undone, so its button is drawn in the danger colour. */
  readonly danger: boolean;
  /** A second button's label, such as Reset, which goes ahead with every field but a check box cleared: the main text box empty, no icon, no colour; null for none. */
  readonly clear: string | null;
  readonly fields: readonly FormField[];
}
