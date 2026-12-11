// The routes that make new sessions or read folders for them: the New session form's folders, its new session or task, a schedule
// run now, and New session in this work item….
import { FOLDERS, NEW_SESSION, PAGE_SESSION, SCHEDULE_RUN } from '@volant/shared/routes/newSessionRoutes';
import type { NewSessionMade } from '@volant/shared/routes/newSessionRoutes';
import { pageClosed } from '../access/pageScopes.js';
import { allowedFolder, folderPlaces, listFolder, rootList } from './folders.js';
import type { FolderRoots } from './folders.js';
import { OPERATION_REUSED, operationKey, record, repeated } from '../routes/operations.js';
import type { OperationKey, Operations } from '../routes/operations.js';
import { handleRoute, handleWorkItemRoute } from '../routes/routeHandler.js';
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
   * Makes a standalone session, empty or with `prompt` as its first message, and starts it: its work item, or why not. `made`
   * runs with the work item in the transaction that makes it.
   */
  newStandalone(folder: string, provider: string, model: string | null, prompt: string | null, made: (workItemId: number) => void): { workItemId: number } | { refused: string };
  /**
   * Makes an ad-hoc task with `prompt`, started when a slot is free when `start`, else waiting for Start: its work item, or why not.
   * `made` runs with the work item in the transaction that makes it.
   */
  newTask(folder: string, provider: string, model: string | null, prompt: string, start: boolean, made: (workItemId: number) => void): { workItemId: number } | { refused: string };
  /** The names of the schedules the list header offers. */
  schedules(): string[];
  /** Runs a schedule now: the run's work item, or why not. */
  runSchedule(name: string): { workItemId: number } | { refused: string };
  /**
   * Starts a new session of the work item with `prompt`, the operator's first message, in `provider` or else its latest session's, with `model`
   * when not null, once the sessions of its ticket in a turn were stopped: the session, or why not. `made` runs with the session in the
   * transaction that makes it.
   */
  newItemSession(workItemId: number, prompt: string, provider: string | undefined, model: string | null, made: (sessionId: string) => void): Promise<{ sessionId: string } | { refused: string }>;
  /** Opens a work item on the page that holds `key`, as its `select` does. */
  show(key: string, workItemId: number): void;
  /** What the page that holds `key` shows: its work item and the earlier session it chose, as text to compare; null for no page. */
  shown(key: string): string | null;
  /** Sends each page its work item's entry again. */
  workItemChanged(): void;
}

/** The work New session, New session in this work item… and Run now make through the flow: a standalone session, a task, a work item's session and a schedule's run. */
export function flowWork(flow: Pick<FlowRunner, 'makeWorkItem' | 'runSchedule' | 'startItemSession'>): Pick<NewSessionDeps, 'newStandalone' | 'newTask' | 'runSchedule' | 'newItemSession'> {
  return {
    newItemSession: (workItemId, prompt, provider, model, made) => flow.startItemSession(workItemId, prompt, provider, model, made),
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
  // New session in this work item… while it waits for the sessions it stopped, by sign-in and `opId`, so a page's retry waits for the same start.
  const starting = new Map<string, { input: string; reply: Promise<ReplyTo<typeof PAGE_SESSION>> }>();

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
    // `page-session`: the dropdown's New session in this work item…, sent with the draft's first message. It starts a
    // session of the work item the page shows, never one the page names, with `text` as its prompt; the work item's earlier sessions stay listed,
    // read-only, and the page shows the new one. A repeated `opId` of the same sign-in, from the same page reconnected under a new key or after a
    // server restart, answers the first session and starts none while the page shows its work item and sends the same text, provider and model.
    handleWorkItemRoute(
      PAGE_SESSION,
      async ({ opId, provider, model, text }, { key, workItemId }) => {
        const actor = deps.actor(key)!;

        if (text.trim() === '') {
          return { status: 400, body: { error: 'Write the first message of the new conversation.' } };
        }

        const chosen = model?.trim() ?? null;
        const operation = newConversation(actor, opId, workItemId, text, provider, chosen);
        const waiting = starting.get(`${actor} ${opId}`);

        if (waiting !== undefined) {
          return waiting.input === operation.input ? waiting.reply : { status: 409, body: { error: OPERATION_REUSED } };
        }

        const reply = (async (): Promise<ReplyTo<typeof PAGE_SESSION>> => {
          const before = deps.shown(key);
          const made = await deps.newItemSession(workItemId, text, provider, chosen, (sessionId) => record(deps.operations, operation, { workItemId, sessionId }, deps.now()));

          if ('refused' in made) {
            return { status: 409, body: { error: made.refused } };
          }

          // The page shows the new session, its current one, even when it showed an earlier one when New session in this work item… was chosen,
          // unless it chose another work item or session while the start waited for a stop.
          if (deps.shown(key) === before) {
            deps.show(key, workItemId);
          }

          deps.workItemChanged();
          return { status: 200, body: { workItemId, sessionId: made.sessionId } };
        })();

        starting.set(`${actor} ${opId}`, { input: operation.input, reply });

        try {
          return await reply;
        } finally {
          starting.delete(`${actor} ${opId}`);
        }
      },
      {
        // The provider and the sign-in first, then a repeat, before the scope generation is checked, since a page that reconnects retries under a
        // new key and scope generation.
        before: ({ opId, provider, model, text }, { key }, shown) => {
          const providers = deps.providers();

          if (provider !== undefined && !providers.some((one) => one.id === provider)) {
            return { status: 400, body: { error: providerChoiceError(providers.map((one) => one.label)) } };
          }

          // A model belongs to the provider it was chosen for, which the latest session's may not be.
          if (model != null && provider === undefined) {
            return { status: 400, body: { error: 'Choose a provider for the model.' } };
          }

          const actor = deps.actor(key);

          if (actor === null) {
            return pageClosed();
          }

          return shown?.workItemId == null ? undefined : (repeated<{ workItemId: number; sessionId: string }>(deps.operations, newConversation(actor, opId, shown.workItemId, text, provider, model?.trim() ?? null)) ?? undefined);
        },
      },
    ),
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

/** A New session in this work item…'s operation, kept by sign-in and bound to the work item the page shows. */
function newConversation(actor: string, opId: string, workItemId: number, text: string, provider: string | undefined, model: string | null): OperationKey {
  // Default keeps the key it had before a model could be chosen, so a send retried across an upgrade answers its first session.
  return operationKey(actor, 'new-conversation', opId, [workItemId, text, provider ?? null, ...(model === null ? [] : [model])]);
}
