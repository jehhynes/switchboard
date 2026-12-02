// The New session form's routes that make work or read folders (PRD R122, R82): its folders, a new session or task, and a schedule run now.
import { FOLDERS, NEW_SESSION, SCHEDULE_RUN } from '@switchboard/core/newSessionRoutes';
import type { NewSessionMade } from '@switchboard/core/newSessionRoutes';
import { MAX_MESSAGE_CHARS } from '@switchboard/conversation';
import { allowedFolder, folderPlaces, listFolder, rootList } from './folders.js';
import type { FolderRoots } from './folders.js';
import { handleRoute } from '../routes/server.js';
import type { ReplyTo, RouteHandler } from '../routes/server.js';

/** How many answers each route keeps by page key and `opId`, so a retried command creates once. */
const KEPT = 100;

export interface NewSessionDeps {
  /** The registered providers, in order. */
  providers(): ReadonlyArray<{ id: string; label: string }>;
  /** The folders the form offers first, which bound a paired device's folders. */
  folderRoots(): FolderRoots;
  /** Puts a folder new work was created in first among the recent folders. */
  rememberFolder(folder: string): void;
  /** Makes a standalone conversation (PRD R122), empty or with `prompt` as its first message, and starts it: its work item, or why not. */
  newStandalone(folder: string, provider: string, model: string | null, prompt: string | null): { workItemId: number } | { refused: string };
  /** Makes an ad-hoc task (PRD R6) with `prompt`, started when a slot is free when `start`, else waiting for Start: its work item, or why not. */
  newTask(folder: string, provider: string, model: string | null, prompt: string, start: boolean): { workItemId: number } | { refused: string };
  /** The names of the schedules the list header offers. */
  schedules(): string[];
  /** Runs a schedule now (PRD R82): the run's work item, or why not. */
  runSchedule(name: string): { workItemId: number } | { refused: string };
  /** Opens a work item on the page that holds `key`, as its `select` does. */
  show(key: string, workItemId: number): void;
  /** Sends each page its conversations again. */
  conversationsChanged(): void;
}

/** The refusal of a provider that is not registered, which names the registered ones, as "Choose Claude or Codex.". */
export function providerChoiceError(labels: readonly string[]): string {
  return labels.length === 0 ? 'No provider is registered.' : `Choose ${labels.length === 1 ? labels[0] : `${labels.slice(0, -1).join(', ')} or ${labels.at(-1)}`}.`;
}

/** Keeps `answer` by `key`, dropping the oldest past `KEPT`. */
function keep<T>(answers: Map<string, T>, key: string, answer: T): void {
  answers.set(key, answer);

  for (const old of [...answers.keys()].slice(0, -KEPT)) {
    answers.delete(old);
  }
}

export function newSessionRoutes(deps: NewSessionDeps): RouteHandler[] {
  // Each success by page key and `opId`; a refusal is not kept, so a retry after it runs again.
  const made = new Map<string, { status: 200; body: NewSessionMade }>();
  const ran = new Map<string, ReplyTo<typeof SCHEDULE_RUN>>();

  return [
    // Without `path`, the starting places, the home folder and drives only on this computer's page; with one, its subfolders.
    handleRoute(FOLDERS, async ({ path }, { remote }) => {
      const roots = deps.folderRoots();

      if (path === null || path.trim() === '') {
        return { status: 200, body: await folderPlaces(roots, !remote) };
      }

      const listed = await listFolder(path, remote ? rootList(roots) : null);

      return 'error' in listed ? { status: 400, body: listed } : { status: 200, body: listed };
    }),
    // Without a first message, or with `run` `now`, a standalone conversation that starts at once; with `queue` or `wait`, an ad-hoc task
    // started when a slot is free or waiting for Start. The folder must pass `allowedFolder`; the work item opens on the page.
    handleRoute(NEW_SESSION, async ({ opId, folder, provider, model, prompt, run }, { key, remote }) => {
      if (prompt !== undefined && prompt.length > MAX_MESSAGE_CHARS) {
        return { status: 400, body: { error: 'Expected {opId, folder, provider, model?, prompt?, run?}.' } };
      }

      const providers = deps.providers();

      if (!providers.some((one) => one.id === provider)) {
        return { status: 400, body: { error: providerChoiceError(providers.map((one) => one.label)) } };
      }

      const message = prompt?.trim() ?? '';

      if (run !== 'now' && message === '') {
        return { status: 400, body: { error: 'A task needs a first message.' } };
      }

      const earlier = made.get(`${key} ${opId}`);

      if (earlier !== undefined) {
        return earlier;
      }

      const allowed = allowedFolder(folder, remote ? rootList(deps.folderRoots()) : null);

      if ('error' in allowed) {
        return { status: 400, body: { error: allowed.error } };
      }

      const chosen = model?.trim() ?? null;
      const result = run === 'now' ? deps.newStandalone(allowed.folder, provider, chosen, message === '' ? null : message) : deps.newTask(allowed.folder, provider, chosen, message, run === 'queue');

      if ('refused' in result) {
        return { status: 409, body: { error: result.refused } };
      }

      const answer: { status: 200; body: NewSessionMade } = { status: 200, body: { workItemId: result.workItemId, folder: allowed.folder, run } };

      keep(made, `${key} ${opId}`, answer);
      deps.rememberFolder(allowed.folder);
      deps.show(key, result.workItemId);
      deps.conversationsChanged();
      return answer;
    }),
    // Only a schedule the list header offers is run; the run opens on the page.
    handleRoute(SCHEDULE_RUN, async ({ opId, schedule }, { key }) => {
      const earlier = ran.get(`${key} ${opId}`);

      if (earlier !== undefined) {
        return earlier;
      }

      if (!deps.schedules().includes(schedule)) {
        return { status: 400, body: { error: `No schedule is named ${schedule}.` } };
      }

      const result = deps.runSchedule(schedule);

      if ('refused' in result) {
        return { status: 409, body: { error: result.refused } };
      }

      const answer: ReplyTo<typeof SCHEDULE_RUN> = { status: 200, body: { done: true, workItemId: result.workItemId } };

      deps.show(key, result.workItemId);
      keep(ran, `${key} ${opId}`, answer);
      return answer;
    }),
  ];
}
