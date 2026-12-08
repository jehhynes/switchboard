// Files attached to a message from the composer (architecture.md § Web page): each work item's files in the attachments slice, which only this
// module writes, kept over a reload; each one's upload to the server; and their chips above the box.
import { UPLOAD } from '@switchboard/shared/routes/sessionInputRoutes';
import { upload as post } from '../connection/call.js';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import type { RequestDeps } from '../connection/request.js';
import { device } from '../shell/deviceStorage.js';
import type { Store } from '../shell/store.js';

/** Where the page keeps each work item's attached files, over a reload. */
const ATTACHMENTS = 'switchboard.attachments';
/** The largest file the composer attaches, the server's limit. */
export const MAX_ATTACH_BYTES = UPLOAD.maxBytes;
/** The most files one message carries. */
export const MAX_ATTACHMENTS = 10;

/** A file attached to a work item's next message; `path` is null while the server takes the file, whose upload `abort` ends. */
export interface Attached {
  readonly id: number;
  readonly name: string;
  readonly path: string | null;
  readonly image: boolean;
  readonly abort: AbortController | null;
}

type Kept = Record<string, Array<{ name: string; path: string; image: boolean }>>;

const kept = (): Kept => {
  const all = device.readJson(ATTACHMENTS);

  return typeof all === 'object' && all !== null ? (all as Kept) : {};
};

/**
 * Adds the attached files' slice to the store, each work item's files, and gives its selectors and commands. `requests` sends the files; the
 * connection asks whether the sign-in is gone when the server answers 401; `refused` hears that the server did not take a work item's file, with why.
 */
export function attachments(store: Store, requests: RequestDeps, connection: Pick<ConnectionSlice, 'check'>, refused: (workItemId: number, error: string) => void) {
  let attachedId = 0;
  const slice = store.own<'attachments', ReadonlyMap<number, readonly Attached[]>>('attachments', new Map());
  const of = (workItemId: number): readonly Attached[] => slice.get().get(workItemId) ?? [];
  /** Reads the files this device kept for a work item, the first time the page shows it, so another tab's files kept meanwhile come too. */
  const load = (workItemId: number): void => {
    if (slice.get().has(workItemId)) {
      return;
    }

    const stored = kept()[workItemId];
    const next = new Map(slice.get());

    next.set(
      workItemId,
      (Array.isArray(stored) ? stored : []).filter((one) => typeof one?.name === 'string' && typeof one.path === 'string').map((one) => ({ id: ++attachedId, name: one.name, path: one.path, image: one.image === true, abort: null })),
    );
    slice.set(next);
  };
  /** Sets a work item's files, and keeps those the server took on this device. */
  const put = (workItemId: number, list: readonly Attached[]): void => {
    const next = new Map(slice.get());

    next.set(workItemId, list);
    slice.set(next);

    const all = kept();
    const ready = list.flatMap((one) => (one.path === null ? [] : [{ name: one.name, path: one.path, image: one.image }]));

    if (ready.length === 0) {
      delete all[workItemId];
    } else {
      all[workItemId] = ready;
    }

    // Best effort: a device that cannot store them, such as one out of space, still sends the files; they are only lost on a reload.
    device.writeJson(ATTACHMENTS, all);
  };
  /** Sends one file to the server for the work item it was attached to, and puts its path on its chip, or drops the chip and says why. */
  const upload = async (workItemId: number, key: string, scopeGen: number, file: File, entry: Attached): Promise<void> => {
    let error: string | null = null;
    let taken: { path: string; image: boolean } | null = null;

    try {
      const send = (retry: boolean) => post(requests, UPLOAD, key, { scopeGen: String(scopeGen), name: entry.name, ...(retry ? { retry: '1' as const } : {}) }, file, entry.abort!.signal);
      let answer: Awaited<ReturnType<typeof send>>;

      try {
        answer = await send(false);
      } catch (failure) {
        if (!(failure instanceof TypeError) || entry.abort?.signal.aborted === true) {
          throw failure;
        }

        answer = await send(true);
      }

      if ('value' in answer) {
        taken = { path: answer.value.path, image: answer.value.image };
      } else {
        if (answer.failed.status === 401) {
          connection.check();
        }

        error = String(answer.failed.body['error'] ?? `${entry.name} was not attached (status ${answer.failed.status}).`);
      }
    } catch (failure) {
      // A chip removed while its file was sent ends its request.
      if (entry.abort?.signal.aborted === true) {
        return;
      }

      error = `${entry.name} was not attached: the server did not answer (${String(failure)}).`;
    }

    const list = of(workItemId);

    if (!list.some((one) => one.id === entry.id)) {
      return;
    }

    if (error !== null) {
      put(workItemId, list.filter((one) => one.id !== entry.id));
      refused(workItemId, error);
    } else {
      put(workItemId, list.map((one) => (one.id === entry.id ? { ...one, ...taken!, abort: null } : one)));
    }
  };

  return {
    // ---- Selectors ----
    /** A work item's files. */
    of,
    /** Runs `listener` after each change of the files. */
    subscribe: slice.subscribe,

    // ---- Commands ----
    load,
    /**
     * Sends files to the server for a work item's next message, at most 10 MB each and 10 to a message, each as a chip at once; answers why any
     * were refused.
     */
    add(workItemId: number, key: string, scopeGen: number, files: readonly File[]): string[] {
      load(workItemId);
      const added: Array<{ entry: Attached; file: File }> = [];
      const refused: string[] = [];

      for (const file of files) {
        const name = file.name === '' ? 'Pasted file' : file.name;

        if (of(workItemId).length + added.length >= MAX_ATTACHMENTS) {
          refused.push(`A message takes at most ${MAX_ATTACHMENTS} files.`);
          break;
        }

        if (file.size === 0 || file.size > MAX_ATTACH_BYTES) {
          refused.push(file.size === 0 ? `${name} is empty.` : `${name} is larger than 10 MB.`);
          continue;
        }

        added.push({ entry: { id: ++attachedId, name, path: null, image: file.type.startsWith('image/'), abort: new AbortController() }, file });
      }

      if (added.length > 0) {
        put(workItemId, [...of(workItemId), ...added.map((one) => one.entry)]);
      }

      for (const { entry, file } of added) {
        void upload(workItemId, key, scopeGen, file, entry);
      }

      return refused;
    },
    /** Removes a work item's file and ends its upload; false when it has no such file. */
    remove(workItemId: number, id: number): boolean {
      load(workItemId);
      const entry = of(workItemId).find((one) => one.id === id);

      if (entry === undefined) {
        return false;
      }

      entry.abort?.abort();
      put(workItemId, of(workItemId).filter((one) => one.id !== id));
      return true;
    },
    /** Drops the files a sent message carried; files attached while it was sent stay. */
    sent(workItemId: number, files: readonly Attached[]): void {
      load(workItemId);
      put(workItemId, of(workItemId).filter((one) => !files.some((sent) => sent.id === one.id)));
    },
  };
}

export type Attachments = ReturnType<typeof attachments>;

/** One attached file: a spinner while the server takes it, then a file or picture icon, its name, and a button that removes it. */
function Chip({ file, onRemove }: { file: Attached; onRemove(id: number): void }) {
  const icon = file.path === null ? 'loading codicon-modifier-spin' : file.image ? 'file-media' : 'file';

  return (
    <span class="attachment" role="listitem" data-attachment={file.id} title={file.path === null ? `Attaching ${file.name}…` : file.name}>
      <span class={`codicon codicon-${icon}`} aria-hidden="true"></span>
      <span class="attachment-name">{file.name}</span>
      <button type="button" class="attachment-remove" aria-label={`Remove ${file.name}`} onClick={() => onRemove(file.id)}>
        <span class="codicon codicon-close" aria-hidden="true"></span>
      </button>
    </span>
  );
}

/** The shown work item's files as chips above the box, whose list is hidden while there are none. */
export function AttachedFiles({ files, onRemove }: { files: readonly Attached[]; onRemove(id: number): void }) {
  return (
    <div class="attachments" role="list" aria-label="Attached files" hidden={files.length === 0}>
      {files.map((file) => (
        <Chip key={file.id} file={file} onRemove={onRemove} />
      ))}
    </div>
  );
}