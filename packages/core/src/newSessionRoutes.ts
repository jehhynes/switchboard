// The New session form's routes (PRD R122): the providers a session can start in, the folders it can run in, a new session or task, and a
// schedule run now (PRD R82) (architecture.md § Web page, List header).
import type { ModelChoice, ProviderDescriptor } from './provider.js';
import { PAGE_COMMAND_PATH } from './route.js';
import type { Route } from './route.js';
import { absentOr, arrayOf, booleanSchema, nullOr, numberSchema, objectOf, oneOf, stringSchema } from './schema.js';
import type { Schema } from './schema.js';

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** `schema`, refusing with `expected` in place of its own reason. */
const expecting = <T>(expected: string, schema: Schema<T>): Schema<T> => ({
  parse: (value) => {
    const parsed = schema.parse(value);

    return 'error' in parsed ? { error: expected } : parsed;
  },
});

/** An object whose every value `schema` parses. */
const recordOf = <T>(schema: Schema<T>): Schema<Record<string, T>> => ({
  parse: (value) => {
    if (!isObject(value)) {
      return { error: 'Expected an object.' };
    }

    const parsed: Record<string, T> = {};

    for (const [key, entry] of Object.entries(value)) {
      const one = schema.parse(entry);

      if ('error' in one) {
        return { error: `${key}: ${one.error}` };
      }

      parsed[key] = one.value;
    }

    return { value: parsed };
  },
});

/** The page's deadline for each of these routes, the page's command deadline (`COMMAND_MS` in packages/web/src/request.ts). */
const NEW_SESSION_MS = 20_000;

/** The providers whose CLI the hub finds, in its order, with each one's configured model and the form's model choices. */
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
    providers: arrayOf(objectOf<ProviderDescriptor>({ id: stringSchema, label: stringSchema, icon: stringSchema })),
    models: recordOf(stringSchema),
    modelChoices: recordOf(arrayOf(objectOf<ModelChoice>({ id: stringSchema, label: stringSchema }))),
    error: absentOr(stringSchema),
  }),
  access: { localOnly: false },
  timeoutMs: NEW_SESSION_MS,
};

/** The starting places of the New session form's folder list and the page's folder browser. */
export interface FolderPlaces {
  /** The folders new work was last created in, newest first. */
  recent: string[];
  repoRoots: string[];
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
  /** Whether more subfolders were left out than the hub lists. */
  more: boolean;
}

const strings = arrayOf(stringSchema);
const places = objectOf<FolderPlaces>({ recent: strings, repoRoots: strings, worktrees: strings, computer: strings });
const listing = objectOf<FolderListing>({ path: stringSchema, parent: nullOr(stringSchema), folders: arrayOf(objectOf({ name: stringSchema, path: stringSchema })), more: booleanSchema });

/**
 * Without `path`, the starting places; with one, its subfolders, or 400 with why the folder cannot be used. A paired device's page reaches only
 * the recent folders, repo roots and worktrees.
 */
export const FOLDERS: Route<{ path: string | null }, FolderPlaces | FolderListing> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-folders`,
  input: expecting('Expected {window, path?}.', objectOf<{ path: string | null }>({ path: { parse: (value) => (value === undefined || value === null ? { value: null } : stringSchema.parse(value)) } })),
  response: { parse: (value) => (isObject(value) && 'path' in value ? listing.parse(value) : places.parse(value)) },
  access: { localOnly: false },
  timeoutMs: NEW_SESSION_MS,
};

/** How the New session form runs a first message: an interactive session now, a task when there is room, or a task that waits for Start. */
export type NewSessionRun = 'now' | 'queue' | 'wait';

export type NewSession = {
  /** The form's operation ID, the same for its retries, so the hub creates once. */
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

const opIdSchema: Schema<string> = { parse: (value) => (typeof value === 'string' && value !== '' && value.length <= 200 ? { value } : { error: 'Expected an operation ID.' }) };

/**
 * A standalone conversation, or with `run` `queue` or `wait` and a first message an ad-hoc task (PRD R6); the work item opens on the page. 400
 * for a folder the page may not use or a provider that is not registered, 409 with the hub's refusal; a repeated `opId` answers the first success.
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
      model: { parse: (value) => (value === undefined || value === null ? { value: null } : typeof value === 'string' && value.trim() !== '' && value.length <= 200 ? { value } : { error: 'Expected a model.' }) },
      prompt: { parse: (value) => (value === undefined || value === null ? { value: undefined } : stringSchema.parse(value)) },
      run: { parse: (value) => (value === undefined || value === null ? { value: 'now' } : oneOf<NewSessionRun>('now', 'queue', 'wait').parse(value)) },
    }),
  ),
  response: objectOf<NewSessionMade>({ workItemId: numberSchema, folder: stringSchema, run: oneOf<NewSessionRun>('now', 'queue', 'wait') }),
  access: { localOnly: false },
  timeoutMs: NEW_SESSION_MS,
};

/** Runs a schedule the list header offers now; its run opens on the page. 400 for another schedule, 409 with the hub's refusal; a repeated `opId` answers the first success. */
export const SCHEDULE_RUN: Route<{ opId: string; schedule: string }, { done: true; workItemId: number }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}page-adhoc`,
  input: expecting('Expected {window, opId, schedule}.', objectOf({ opId: opIdSchema, schedule: stringSchema })),
  response: objectOf<{ done: true; workItemId: number }>({ done: { parse: (value) => (value === true ? { value: true } : { error: 'Expected true.' }) }, workItemId: numberSchema }),
  access: { localOnly: false },
  timeoutMs: NEW_SESSION_MS,
};
