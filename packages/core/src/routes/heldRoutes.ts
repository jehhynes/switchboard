// The page's routes for background sessions (architecture.md § Visibility of held sessions, § Restarting the holder): the held sessions
// listed, one stopped or opened in the terminal app, and Restart and resume. Opening a terminal and restarting the holder act on this computer,
// so they are local-only.
import { COMMAND_MS, PAGE_COMMAND_PATH } from './route.js';
import type { Route } from './route.js';
import { absentOr, arrayOf, booleanSchema, expecting, isObject, nullOr, numberSchema, objectOf, stringSchema, trueSchema } from './schema.js';
import type { Schema } from './schema.js';

/**
 * A row of Background sessions (PRD R94): the work item's key or `No work item`, the session IDs, folder, state, idle time, memory and attached
 * terminals; `terminal` is what Open in terminal runs, null for an orphan, which no session of the store names.
 */
export interface HeldView {
  session: string;
  item: string;
  nativeSessionId: string;
  cwd: string;
  state: string;
  idle: string;
  memory: string;
  clients: number;
  orphan: boolean;
  /** The process has exited, whatever state the store still holds; Stop is then refused. */
  exited: boolean;
  terminal: object | null;
}

const objectSchema: Schema<object> = { parse: (value) => (isObject(value) ? { value } : { error: 'Expected an object.' }) };
const heldId: Schema<{ id: string }> = expecting('Expected {window, id}.', objectOf<{ id: string }>({ id: { parse: (value) => (typeof value === 'string' && value !== '' ? { value } : { error: 'Expected an ID.' }) } }));

/** The held sessions, read from the holder again first; 500 when the holder does not answer. */
export const HELD_LIST: Route<Record<string, never>, { held: HeldView[] }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}held-list`,
  input: { parse: () => ({ value: {} }) },
  response: objectOf<{ held: HeldView[] }>({
    held: arrayOf(
      objectOf<HeldView>({ session: stringSchema, item: stringSchema, nativeSessionId: stringSchema, cwd: stringSchema, state: stringSchema, idle: stringSchema, memory: stringSchema, clients: numberSchema, orphan: booleanSchema, exited: booleanSchema, terminal: nullOr(objectSchema) }),
    ),
  }),
  access: { localOnly: false },
  timeoutMs: COMMAND_MS,
};

/**
 * Stops the held session `id` names, a Switchboard session ID, a current or retired native session ID or its 8-character prefix, as any Stop does,
 * answering the Switchboard session ID; 404 for an unknown or ambiguous ID and 409 with any other refusal.
 */
export const HELD_STOP: Route<{ id: string }, { stopped: string }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}held-stop`,
  input: heldId,
  response: objectOf<{ stopped: string }>({ stopped: stringSchema }),
  access: { localOnly: false },
  timeoutMs: COMMAND_MS,
};

/** Opens the held session `id` in the terminal app on this computer, through its attach client; 404 for no held session and 409 with any other refusal. */
export const HELD_OPEN: Route<{ id: string }, { opening: true }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}held-open`,
  input: heldId,
  response: objectOf<{ opening: true }>({ opening: trueSchema }),
  access: { localOnly: true },
  timeoutMs: COMMAND_MS,
};

/**
 * Restart and resume of a terminal holder from an older build, started in the background. `detail`, the confirmation the operator accepted, must
 * still be the one the list header's notice asks; 409 when it is not, and with any other refusal, such as a restart already running.
 */
export const HOLDER_RESTART: Route<{ detail?: string }, { started: true }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-holder-restart`,
  input: expecting('Expected {window, detail?}.', objectOf<{ detail?: string }>({ detail: absentOr(stringSchema) })),
  response: objectOf<{ started: true }>({ started: trueSchema }),
  access: { localOnly: true },
  timeoutMs: COMMAND_MS,
};
