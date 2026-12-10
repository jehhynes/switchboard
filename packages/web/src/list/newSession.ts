// The New session form: the `newSession` slice, which holds the form's fields, what the server listed for it and the folder browser over
// it, and the commands that change and send it. Only this module writes the slice; newSessionForm.tsx draws it.
import { samePath } from '@volant/domain/git/repo';
import type { PageHeader } from '@volant/shared/routes/listHeaderRoutes';
import type { ProviderDescriptor, FolderPlaces } from '@volant/shared/routes/newSessionRoutes';
import { FOLDERS, NEW_SESSION, PROVIDER_LIST, SCHEDULE_RUN } from '@volant/shared/routes/newSessionRoutes';
import { call } from '../connection/call.js';
import type { Post } from '../connection/call.js';
import { device } from '../shell/deviceStorage.js';
import type { SelectCommands } from '../shell/selectCommands.js';
import type { Store } from '../shell/store.js';
import type { HeaderDialog } from './headerDialog.js';
import type { ListSlice } from './listSlice.js';

/** How long after the last key the form asks the server about a typed folder. */
export const FOLDER_CHECK_MS = 300;

/** What a form says when the server finds no provider's CLI and gives no reason. */
export const NO_PROVIDER = 'No provider is installed.';

/** How the form runs a first message: an interactive session now, a task when there is room, or a task that waits for Start. */
export type RunAs = 'now' | 'queue' | 'wait';

/** The Run as choices, in the form's order. */
export const RUN_AS: ReadonlyArray<{ value: RunAs; label: string }> = [
  { value: 'now', label: 'Interactive, start now' },
  { value: 'queue', label: 'Task, start when there is room' },
  { value: 'wait', label: 'Task, wait for me to start it' },
];

/** Where this device keeps the Run as chosen last, which the form offers next time. */
export const RUN_AS_KEY = 'volant.newSession.run';

/** The Model list's value for Other…, which shows a text box. */
export const OTHER_MODEL = ':other';

/** The model a Model list sends: null for Default, the typed name for Other…, else the choice's id. */
export function chosenModel(model: string, otherModel: string): string | null {
  return model === '' ? null : model === OTHER_MODEL ? otherModel.trim() : model;
}

/** The Repository list's Other folder…, which shows the Folder field. */
export const OTHER_FOLDER = ':other';

/** The repositories the form offers: those the server's folders list, else the list header's while they load. */
export function offeredRepos(form: Pick<NewSessionForm, 'places'>, header: Pick<PageHeader, 'repos'> | null): ReadonlyArray<{ name: string; folder: string }> {
  return form.places?.repos ?? header?.repos ?? [];
}

/** The listed repository the form's folder is, or null for Other folder…, as chosen or for a folder no repository has. */
export function chosenRepo(form: Pick<NewSessionForm, 'places' | 'folder' | 'otherFolder'>, header: Pick<PageHeader, 'repos'> | null): { name: string; folder: string } | null {
  return form.otherFolder ? null : (offeredRepos(form, header).find((repo) => form.folder !== '' && samePath(repo.folder, form.folder)) ?? null);
}

/** Whether a Model list can send: any choice but Other… with no name typed. */
export function modelReady(model: string, otherModel: string): boolean {
  return model !== OTHER_MODEL || otherModel.trim() !== '';
}

/** The folder browser over the form: a folder's subfolders, or the starting places while `path` is null. */
export interface FolderBrowser {
  readonly path: string | null;
  readonly parent: string | null;
  readonly folders: ReadonlyArray<{ readonly name: string; readonly path: string }>;
  readonly more: boolean;
  readonly busy: boolean;
  readonly error: string | null;
}

/** The form. `opId` stays the same for the form's retries, so the server creates once. */
export interface NewSessionForm {
  readonly opId: string;
  readonly folder: string;
  /** Whether Other folder… was chosen in the Repository list, which shows the Folder field even for a listed repository's folder. */
  readonly otherFolder: boolean;
  /** Why the server refuses the typed folder, or null. */
  readonly folderError: string | null;
  /** Whether the folder list under the field is open. */
  readonly folderOpen: boolean;
  readonly places: Readonly<FolderPlaces> | null;
  readonly browser: FolderBrowser | null;
  readonly provider: string;
  /** The providers whose CLI the server finds, in its order; null while they load. */
  readonly installed: ReadonlyArray<Readonly<ProviderDescriptor>> | null;
  /** Each provider's configured model, which Default names. */
  readonly models: Readonly<Record<string, string>>;
  readonly choices: Readonly<Record<string, ReadonlyArray<{ readonly id: string; readonly label: string }>>>;
  /** The chosen model: '' for Default, `OTHER_MODEL` for Other…, else a choice's id. */
  readonly model: string;
  readonly otherModel: string;
  readonly prompt: string;
  readonly run: RunAs;
  readonly more: boolean;
  /** The schedule Run a schedule now runs, or '' for none. */
  readonly schedule: string;
  readonly busy: boolean;
  /** Why the form cannot be used, such as a failed provider lookup, or null. */
  readonly error: string | null;
  /** The server's refusal of the last Start, Add or Run, or null; a change of folder, provider or schedule clears it, since it answered another form. */
  readonly refusal: string | null;
}

const BLANK: NewSessionForm = { opId: '', folder: '', otherFolder: false, folderError: null, folderOpen: false, places: null, browser: null, provider: '', installed: null, models: {}, choices: {}, model: '', otherModel: '', prompt: '', run: 'now', more: false, schedule: '', busy: false, error: null, refusal: null };

/** The Run as this device chose last, Interactive, start now by default. */
function lastRun(): RunAs {
  const kept = device.read(RUN_AS_KEY);

  return kept === 'queue' || kept === 'wait' ? kept : 'now';
}

/**
 * Adds the New session form's slice to the store. `dialogs` shows the form; `list` gives the server's repositories and schedules, read as the form
 * acts; `selecting` opens the work item a send created; `signal` ends the folder check's timer with the page.
 */
export function newSession(store: Store, post: Post, dialogs: HeaderDialog, list: Pick<ListSlice, 'get'>, selecting: Pick<SelectCommands, 'select'>, now: () => number, signal: AbortSignal) {
  const slice = store.own<'newSession', NewSessionForm>('newSession', BLANK);
  let ops = 0;
  // Each folder check asked of the server while the operator types, so a newer one drops an older answer.
  let folderCheck = 0;
  let folderTimer: ReturnType<typeof setTimeout> | null = null;
  const stopCheck = (): void => {
    if (folderTimer !== null) {
      clearTimeout(folderTimer);
      folderTimer = null;
    }
  };

  signal.addEventListener('abort', stopCheck);

  /** Whether the form `opId` still shows, so an answer for it may change it. */
  const live = (opId: string): boolean => !signal.aborted && dialogs.shown() === 'new' && slice.get().opId === opId;
  const update = (change: Partial<NewSessionForm>): void => slice.set({ ...slice.get(), ...change });
  const updateBrowser = (change: Partial<FolderBrowser>): void => {
    const browser = slice.get().browser;

    if (browser !== null) update({ browser: { ...browser, ...change } });
  };
  /** Asks the server whether the typed folder can be used, shortly after the last key; its refusal shows under the field. */
  const checkFolder = (): void => {
    stopCheck();

    const run = ++folderCheck;
    const { opId, folder } = slice.get();
    const path = folder.trim();

    folderTimer = setTimeout(() => {
      folderTimer = null;

      if (path === '') {
        if (live(opId)) update({ folderError: null });
        return;
      }

      void call(post, FOLDERS, { path }).then((answer) => {
        if (run === folderCheck && live(opId)) {
          update({ folderError: 'failed' in answer ? String(answer.failed.body['error'] ?? 'Volant Code did not check the folder.') : null });
        }
      });
    }, FOLDER_CHECK_MS);
  };
  /** Opens the folder browser at `path`, or at the starting places with null. */
  const browse = async (path: string | null): Promise<void> => {
    const { opId, browser: before } = slice.get();

    if (path === null) {
      update({ folderOpen: false, browser: { path: null, parent: null, folders: [], more: false, busy: false, error: null } });
      return;
    }

    const browser: FolderBrowser = { path: before?.path ?? null, parent: before?.parent ?? null, folders: before?.folders ?? [], more: false, busy: true, error: null };

    update({ folderOpen: false, browser });

    const answer = await call(post, FOLDERS, { path });

    if (!live(opId) || slice.get().browser !== browser) {
      return;
    }

    if ('failed' in answer) {
      updateBrowser({ busy: false, error: String(answer.failed.body['error'] ?? 'Volant Code did not list the folder.') });
    } else if ('folders' in answer.value) {
      updateBrowser({ busy: false, path: answer.value.path, parent: answer.value.parent, folders: answer.value.folders, more: answer.value.more });
    } else {
      // A blank path answers the starting places, which list no folder.
      updateBrowser({ busy: false, path, parent: null, folders: [], more: false });
    }
  };

  return {
    get: (): NewSessionForm => slice.get(),
    subscribe: slice.subscribe,
    /**
     * The + button's form: the folder used last, else the first repository the server's folders list, else the list's first as it answers,
     * shown as its repository when it is a listed one; the default provider and Default model; Run as as this device chose last.
     */
    open: async (): Promise<void> => {
      const opId = `header-${now().toString(36)}-${(++ops).toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

      stopCheck();
      slice.set({ ...BLANK, opId, run: lastRun() });
      dialogs.open('new');

      const [providers, places] = await Promise.all([call(post, PROVIDER_LIST, {}), call(post, FOLDERS, { path: null })]);

      if (!live(opId)) {
        return;
      }

      const listed = 'value' in places && !('folders' in places.value) ? places.value : null;
      const form = slice.get();
      const offered = 'value' in providers ? providers.value : null;
      const installed = offered?.providers ?? [];
      const named = offered?.defaultProvider ?? '';

      const header = list.get().header;
      // A folder typed while the server answered stays.
      const folder = form.folder === '' ? (listed?.recent[0] ?? listed?.repos[0]?.folder ?? header?.repos[0]?.folder ?? '') : form.folder;

      update({
        places: listed,
        folder,
        // A folder no listed repository has shows as Other folder…, and stays there as it changes.
        otherFolder: form.otherFolder || (folder !== '' && !offeredRepos({ places: listed }, header).some((repo) => samePath(repo.folder, folder))),
        installed,
        error: installed.length === 0 ? String(offered?.error ?? ('failed' in providers ? providers.failed.body['error'] : undefined) ?? NO_PROVIDER) : null,
        provider: installed.some((one) => one.id === named) ? named : (installed[0]?.id ?? ''),
        models: offered?.models ?? {},
        choices: offered?.modelChoices ?? {},
      });
    },
    /** Closes the form, unless it is sending. */
    close: (): void => {
      if (slice.get().busy) return;
      stopCheck();
      dialogs.close();
    },
    /** Escape: closes the folder list or the folder browser, and answers whether it did, so the form closes otherwise. */
    escape: (): boolean => {
      const { folderOpen, browser } = slice.get();

      if (!folderOpen && browser === null) return false;
      update({ folderOpen: false, browser: null });
      return true;
    },
    /** The typed folder: the server checks it; `listing` opens the folder list under the field, as typing does. */
    typeFolder: (folder: string, listing: boolean): void => {
      if (slice.get().folder === folder) return;
      update({ folder, folderError: null, folderOpen: listing, refusal: null });
      checkFolder();
    },
    /** A repository chosen in the Repository list, whose folder the session runs in, or `OTHER_FOLDER`, which shows the Folder field. */
    chooseRepo: (name: string): void => {
      if (name === OTHER_FOLDER) {
        update({ otherFolder: true });
        return;
      }

      const repo = offeredRepos(slice.get(), list.get().header).find((one) => one.name === name);

      if (repo !== undefined) {
        update({ folder: repo.folder, otherFolder: false, folderOpen: false, folderError: null, refusal: null });
        checkFolder();
      }
    },
    /** The model chosen: '' for Default, `OTHER_MODEL` for Other…, else a choice's id. */
    setModel: (model: string): void => update({ model }),
    /** The model typed under Other…. */
    setOtherModel: (otherModel: string): void => update({ otherModel }),
    setPrompt: (prompt: string): void => update({ prompt }),
    /** The schedule Run a schedule now runs, or '' for none. */
    setSchedule: (schedule: string): void => update({ schedule, refusal: null }),
    setRun: (run: RunAs): void => update({ run }),
    toggleFolders: (): void => update({ folderOpen: !slice.get().folderOpen }),
    pickFolder: (folder: string): void => {
      update({ folder, folderOpen: false, folderError: null, refusal: null });
      checkFolder();
    },
    /** Browse…: the browser at the typed folder while the server takes it, else at the starting places. */
    browseFolders: (): void => {
      const { folder, folderError } = slice.get();

      void browse(folder.trim() !== '' && folderError === null ? folder.trim() : null);
    },
    browse: (path: string | null): void => void browse(path),
    /** Back: the form again. */
    closeBrowser: (): void => update({ browser: null }),
    /** Use this folder: the browser's folder becomes the form's. */
    useBrowsed: (): void => {
      const path = slice.get().browser?.path ?? null;

      if (path === null) return;
      // A check of the folder typed before drops its answer.
      folderCheck++;
      stopCheck();
      update({ folder: path, folderError: null, browser: null, refusal: null });
    },
    /** Another installed provider, whose models differ, so the model goes back to Default. */
    chooseProvider: (provider: string): void => {
      const form = slice.get();

      if (provider !== form.provider && (form.installed ?? []).some((one) => one.id === provider)) {
        update({ provider, model: '', otherModel: '', refusal: null });
      }
    },
    /** More options, which hides the schedule to run as it closes. */
    toggleMore: (): void => {
      const more = !slice.get().more;

      update({ more, ...(more || slice.get().schedule === '' ? {} : { schedule: '', refusal: null }) });
    },
    /**
     * Start, Add or Run: sends the form, as a run of its schedule when it names one; a schedule the list no longer has runs nothing. A refusal
     * keeps it open with the reason, and the work item it created opens, a task that waits or queues included.
     */
    go: async (): Promise<void> => {
      const form = slice.get();
      const schedules = list.get().header?.schedules ?? [];

      if (form.busy || !live(form.opId)) return;

      const scheduled = form.schedule !== '';

      // A schedule gone from the list since it was chosen runs nothing: the form stays open with why.
      if (scheduled && !schedules.some((one) => one.name === form.schedule)) {
        update({ refusal: `The schedule ${form.schedule} is no longer in settings.json.` });
        return;
      }

      update({ busy: true, refusal: null });

      const message = form.prompt.trim();
      const run: RunAs = message === '' ? 'now' : form.run;
      const model = chosenModel(form.model, form.otherModel);
      const answer = scheduled
        ? await call(post, SCHEDULE_RUN, { opId: form.opId, schedule: form.schedule })
        : await call(post, NEW_SESSION, { opId: form.opId, folder: form.folder.trim(), provider: form.provider, model, ...(message === '' ? {} : { prompt: message }), run });

      if (slice.get().opId !== form.opId) return;

      if ('failed' in answer) {
        const now = slice.get();
        // A folder, provider or schedule changed while the server answered gets no refusal of the form sent.
        const same = now.folder === form.folder && now.provider === form.provider && now.schedule === form.schedule;

        update({ busy: false, refusal: same ? String(answer.failed.body['error'] ?? 'The server did not answer.') : null });
        return;
      }

      update({ busy: false });

      if (!scheduled && message !== '') {
        // A browser that keeps nothing offers the default next time.
        device.write(RUN_AS_KEY, run);
      }

      if (dialogs.shown() === 'new') {
        stopCheck();
        dialogs.close();
      }

      void selecting.select(answer.value.workItemId);
    },
  };
}

export type NewSession = ReturnType<typeof newSession>;
