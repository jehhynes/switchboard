// The New session form's routes that make work or read folders (PRD R122, R82): its folders, a new session or task, and a schedule run now.
import { FOLDERS, NEW_SESSION, SCHEDULE_RUN } from '@switchboard/core/newSessionRoutes';
import type { NewSessionMade } from '@switchboard/core/newSessionRoutes';
import { pageClosed } from '../access/pageScopes.js';
import { allowedFolder, folderPlaces, listFolder, rootList } from './folders.js';
import type { FolderRoots } from './folders.js';
import { operationKey, record, repeated } from '../routes/operations.js';
import type { Operations } from '../routes/operations.js';
import { handleRoute } from '../routes/routeHandler.js';
import type { ReplyTo, RouteHandler } from '../routes/routeHandler.js';
import type { FlowRunner } from '../flow/flowRunner.js';

/** How many answers Run a schedule now keeps by page key and `opId`, so a retried command runs once. */
const KEPT = 100;

export interface NewSessionDeps {
  /** The registered providers, in order. */
  providers(): ReadonlyArray<{ id: string; label: string }>;
  /** The folders the form offers first, which bound a paired device's folders. */
  folderRoots(): FolderRoots;
  /** Puts a folder new work was created in first among the recent folders. */
  rememberFolder(folder: string): void;
  /** The stored operations of New session, so a repeated one creates nothing more. */
  operations: Operations;
  /** Who holds page key `key`: its sign-in, whose operations a page reconnected under a new key finds, or null for a key no open page holds. */
  actor(key: string): string | null;
  now(): number;
  /**
   * Makes a standalone session (PRD R122), empty or with `prompt` as its first message, and starts it: its work item, or why not. `made`
   * runs with the work item in the transaction that makes it.
   */
  newStandalone(folder: string, provider: string, model: string | null, prompt: string | null, made: (workItemId: number) => void): { workItemId: number } | { refused: string };
  /**
   * Makes an ad-hoc task (PRD R6) with `prompt`, started when a slot is free when `start`, else waiting for Start: its work item, or why not.
   * `made` runs with the work item in the transaction that makes it.
   */
  newTask(folder: string, provider: string, model: string | null, prompt: string, start: boolean, made: (workItemId: number) => void): { workItemId: number } | { refused: string };
  /** The names of the schedules the list header offers. */
  schedules(): string[];
  /** Runs a schedule now (PRD R82): the run's work item, or why not. */
  runSchedule(name: string): { workItemId: number } | { refused: string };
  /** Opens a work item on the page that holds `key`, as its `select` does. */
  show(key: string, workItemId: number): void;
  /** Sends each page its work item's entry again. */
  workItemChanged(): void;
}

/** The work New session and Run now make through the flow: a standalone session, a task and a schedule's run. */
export function flowWork(flow: Pick<FlowRunner, 'makeWorkItem' | 'runSchedule'>): Pick<NewSessionDeps, 'newStandalone' | 'newTask' | 'runSchedule'> {
  return {
    newStandalone: (folder, provider, model, prompt, made) => flow.makeWorkItem({ type: 'new-session', repoRoot: folder, provider, model, ...(prompt === null ? {} : { prompt }) }, 'The session was not made.', made),
    newTask: (folder, provider, model, prompt, start, made) => flow.makeWorkItem({ type: 'adhoc', prompt, repoRoot: folder, start, provider, model }, 'The task was not made.', made),
    runSchedule: (name) => flow.runSchedule(name),
  };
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
    // Without a first message, or with `run` `now`, a standalone session that starts at once; with `queue` or `wait`, an ad-hoc task
    // started when a slot is free or waiting for Start. The folder must pass `allowedFolder`; the work item opens on the page.
    handleRoute(NEW_SESSION, async ({ opId, folder, provider, model, prompt, run }, { key, remote }) => {
      const providers = deps.providers();

      if (!providers.some((one) => one.id === provider)) {
        return { status: 400, body: { error: providerChoiceError(providers.map((one) => one.label)) } };
      }

      const message = prompt?.trim() ?? '';

      if (run !== 'now' && message === '') {
        return { status: 400, body: { error: 'A task needs a first message.' } };
      }

      // A success is kept by sign-in and `opId`, bound to the request; a refusal is not kept, so a retry after it runs again.
      const actor = deps.actor(key);

      if (actor === null) {
        return pageClosed();
      }

      const operation = operationKey(actor, 'new-session', opId, [folder, provider, model, prompt, run]);
      const earlier = repeated<NewSessionMade>(deps.operations, operation);

      if (earlier !== null) {
        return earlier;
      }

      const allowed = allowedFolder(folder, remote ? rootList(deps.folderRoots()) : null);

      if ('error' in allowed) {
        return { status: 400, body: { error: allowed.error } };
      }

      const chosen = model?.trim() ?? null;
      const answer = (workItemId: number): NewSessionMade => ({ workItemId, folder: allowed.folder, run });
      const made = (workItemId: number): void => record(deps.operations, operation, answer(workItemId), deps.now());
      const result = run === 'now' ? deps.newStandalone(allowed.folder, provider, chosen, message === '' ? null : message, made) : deps.newTask(allowed.folder, provider, chosen, message, run === 'queue', made);

      if ('refused' in result) {
        return { status: 409, body: { error: result.refused } };
      }

      deps.rememberFolder(allowed.folder);
      deps.show(key, result.workItemId);
      deps.workItemChanged();
      return { status: 200, body: answer(result.workItemId) };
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
