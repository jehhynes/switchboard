// The New session form's routes: the providers a session can start in, the folders it can run in, a new session or task, and a
// schedule run now.
import { COMMAND_MS, MAX_MESSAGE_CHARS, PAGE_COMMAND_PATH, SEND_TRY_MS } from './route.js';
import type { Route } from './route.js';
import type { Schema } from './schema.js';
import { absentOr, arrayOf, booleanSchema, expecting, isObject, nullOr, numberSchema, objectOf, oneOf, opIdSchema, recordOf, stringSchema, textUpTo, trueSchema } from './schema.js';

/** The providers whose CLI the server finds, in its order, with each one's configured model and the form's model choices. */
export interface ProviderList {
  defaultProvider: string;
  providers: ProviderDescriptor[];
  models: Record<string, string>;
  modelChoices: Record<string, ModelChoice[]>;
  /** Why no provider is offered, when none is installed. */
  error?: string;
}

export const PROVIDER_LIST: Route<Record<string, never>, ProviderList> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}providers`,
  input: { parse: () => ({ value: {} }) },
  response: objectOf<ProviderList>({
    defaultProvider: stringSchema,
    providers: arrayOf(objectOf<ProviderDescriptor>({ id: stringSchema, label: stringSchema, icon: stringSchema, color: absentOr(objectOf({ dark: stringSchema, light: stringSchema })) })),
    models: recordOf(stringSchema),
    modelChoices: recordOf(arrayOf(objectOf<ModelChoice>({ id: stringSchema, label: stringSchema }))),
    error: absentOr(stringSchema),
  }),
  access: { localOnly: false, scope: 'page' },
  timeoutMs: COMMAND_MS,
};

/** The starting places of the New session form's folder list and the page's folder browser. */
export interface FolderPlaces {
  /** The folders new work was last created in, newest first. */
  recent: string[];
  /** The repositories in settings whose folders exist. */
  repos: Array<{ name: string; folder: string }>;
  /** The worktrees of work items that are not done. */
  worktrees: string[];
  /** On this computer's page only: the home folder, then each drive or the file system's root. */
  computer: string[];
}

/** A folder's subfolders as the page's folder browser lists them. */
export interface FolderListing {
  /** The folder's canonical path. */
  path: string;
  /** Its parent, or null at a drive's root or, on a paired device, at the top of an allowed folder. */
  parent: string | null;
  folders: { name: string; path: string }[];
  /** Whether more subfolders were left out than the server lists. */
  more: boolean;
}

const strings = arrayOf(stringSchema);
const places = objectOf<FolderPlaces>({ recent: strings, repos: arrayOf(objectOf<{ name: string; folder: string }>({ name: stringSchema, folder: stringSchema })), worktrees: strings, computer: strings });
const listing = objectOf<FolderListing>({ path: stringSchema, parent: nullOr(stringSchema), folders: arrayOf(objectOf({ name: stringSchema, path: stringSchema })), more: booleanSchema });

/**
 * Without `path`, the starting places; with one, its subfolders, or 400 with why the folder cannot be used. A paired device's page reaches only
 * the recent folders, listed repositories and worktrees.
 */
export const FOLDERS: Route<{ path: string | null }, FolderPlaces | FolderListing> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-folders`,
  input: expecting('Expected {pageKey, path?}.', objectOf<{ path: string | null }>({ path: { parse: (value) => (value === undefined || value === null ? { value: null } : stringSchema.parse(value)) } })),
  response: { parse: (value) => (isObject(value) && 'path' in value ? listing.parse(value) : places.parse(value)) },
  access: { localOnly: false, scope: 'page' },
  timeoutMs: COMMAND_MS,
};

/** How the New session form runs a first message: an interactive session now, a task when there is room, or a task that waits for Start. */
export type NewSessionRun = 'now' | 'queue' | 'wait';

/** A model chosen for a new session: a name of up to 200 characters, or null, also when left out, for its provider's configured one. */
const modelSchema: Schema<string | null> = { parse: (value) => (value === undefined || value === null ? { value: null } : typeof value === 'string' && value.trim() !== '' && value.length <= 200 ? { value } : { error: 'Expected a model.' }) };

export type NewSession = {
  /** The form's operation ID, the same for its retries, so the server creates once. */
  opId: string;
  folder: string;
  provider: string;
  /** A model of the provider's, or null for its configured one. */
  model: string | null;
  /** The first message; none when left out. */
  prompt?: string;
  run: NewSessionRun;
};

export interface NewSessionMade {
  workItemId: number;
  folder: string;
  run: NewSessionRun;
}

/**
 * A standalone session, or with `run` `queue` or `wait` and a first message an ad-hoc task; the work item opens on the page. 400
 * for a folder the page may not use or a provider that is not registered, 409 with the server's refusal. A repeated `opId` of the same sign-in, also
 * after a reconnect or a server restart, answers the first success, and 409 with other fields.
 */
export const NEW_SESSION: Route<NewSession, NewSessionMade> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-new-session`,
  input: expecting(
    'Expected {opId, folder, provider, model?, prompt?, run?}.',
    objectOf<NewSession>({
      opId: opIdSchema,
      folder: stringSchema,
      provider: stringSchema,
      model: modelSchema,
      prompt: { parse: (value) => (value === undefined || value === null ? { value: undefined } : textUpTo(MAX_MESSAGE_CHARS).parse(value)) },
      run: { parse: (value) => (value === undefined || value === null ? { value: 'now' } : oneOf<NewSessionRun>('now', 'queue', 'wait').parse(value)) },
    }),
  ),
  response: objectOf<NewSessionMade>({ workItemId: numberSchema, folder: stringSchema, run: oneOf<NewSessionRun>('now', 'queue', 'wait') }),
  access: { localOnly: false, scope: 'page' },
  timeoutMs: COMMAND_MS,
};

/**
 * How long New session in this work item… waits for the sessions in a turn it stopped to end: a stop can wait behind a start for the start's
 * deadline (120 s) and then run to its own (60 s); the page keeps sending it while the server waits.
 */
export const ITEM_SESSION_STOP_MS = 190_000;

export type ItemSession = {
  scopeGen: number;
  /** The draft's operation ID, the same for its retries, so the server starts one session. */
  opId: string;
  /** The first message, the new session's prompt. */
  text: string;
  /** A registered provider; the work item's latest session's when left out. */
  provider?: string;
  /** A model of `provider`'s, which needs `provider`; null or left out for the model the session would start with otherwise. */
  model?: string | null;
};

/**
 * New session in this work item…: starts a new session of the work item the page shows, never one the page names, with `text` as its prompt, and
 * shows it; its earlier sessions stay listed, read-only. 400 for empty text, a provider that is not registered or a model without a provider,
 * 403 with no selection, 409 for a stale `scopeGen` and with the server's refusal. A repeated `opId` of the same sign-in, also after a reconnect
 * or a server restart, answers the first session while the page shows its work item and sends the same text, provider and model; 409 when it does not.
 */
export const PAGE_SESSION: Route<ItemSession, { workItemId: number; sessionId: string }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-session`,
  input: expecting(
    'Expected {pageKey, scopeGen, opId, text, provider?, model?}.',
    objectOf<ItemSession>({ scopeGen: numberSchema, opId: opIdSchema, text: textUpTo(MAX_MESSAGE_CHARS), provider: absentOr(stringSchema), model: absentOr(modelSchema) }),
  ),
  response: objectOf<{ workItemId: number; sessionId: string }>({ workItemId: numberSchema, sessionId: stringSchema }),
  access: { localOnly: false, scope: 'work-item' },
  timeoutMs: SEND_TRY_MS,
};

/** Runs a schedule the list header offers now; its run opens on the page. 400 for another schedule, 409 with the server's refusal; a repeated `opId` answers the first success. */
export const SCHEDULE_RUN: Route<{ opId: string; schedule: string }, { done: true; workItemId: number }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-adhoc`,
  input: expecting('Expected {pageKey, opId, schedule}.', objectOf({ opId: opIdSchema, schedule: stringSchema })),
  response: objectOf<{ done: true; workItemId: number }>({ done: trueSchema, workItemId: numberSchema }),
  access: { localOnly: false, scope: 'page' },
  timeoutMs: COMMAND_MS,
};

/** A provider's mark is SVG path data in a 24 by 24 box. Without theme colours it takes the text colour. */
export interface ProviderDescriptor {
  id: string;
  label: string;
  icon: string;
  color?: { light: string; dark: string };
}

/** A model the New session form's Model list offers: what is sent, and what it shows. */
export interface ModelChoice {
  id: string;
  label: string;
}
