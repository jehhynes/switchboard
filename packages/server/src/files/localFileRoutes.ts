// The page's local file routes: a file's or folder's view, and a picture's, PDF's, recording's or
// video's bytes, read for the page key's selected conversation.
import { createHash } from 'node:crypto';
import { LOCAL_FILE, LOCAL_FILE_RAW, shownIn } from '@volant/shared/routes/fileRoutes';
import { handleFileRoute, handleWorkItemRoute } from '../routes/routeHandler.js';
import type { RouteHandler } from '../routes/routeHandler.js';
import { ticketRoot } from '@volant/domain/git/repo';
import type { Session } from '@volant/domain/model';
import type { Settings } from '@volant/domain/settings/settings';
import type { Store } from '../db/store.js';
import { readInScope, scopeChanged } from '../access/pageScopes.js';
import type { ScopeRefusal, WorkItemScope } from '../access/pageScopes.js';
import { listedRow } from '../read-model/readModel.js';
import type { ReadModel } from '../read-model/readModel.js';
import { pageReportOf } from '../work-item-actions/pageOpens.js';
import { LOCAL_FILES_PAIRED_ONLY, localRoots, mainCheckout, openPageFile, rawMime } from './localFiles.js';
import type { LocalOpened } from './localFiles.js';

/**
 * Opens a local file or folder a link in the page's selected conversation names, by its real path, only inside that conversation's folders and
 * scratchpads, or for a paired device (`paired`) only a file inside its current session's working folder and checkouts; null for any other.
 */
export type OpenLocal = (scope: WorkItemScope, target: string, paired: boolean) => Promise<LocalOpened | null>;

export interface PageLocalFilesDeps {
  store: { work: Pick<Store['work'], 'workItem' | 'ticket' | 'worktreeFor' | 'reposBySource'>; sessions: Pick<Store['sessions'], 'sessionsFor'> };
  settings(): Settings;
  /** The list as it stands, whose row names an awaiting-approval report's draft. */
  model(): Pick<ReadModel, 'groups'>;
  /** The folders a session's provider keeps its files in, such as its scratchpad. */
  providerRoots(session: Session): Promise<readonly string[]>;
  /** The Volant Code folder, which no link reaches. */
  volantFolder: string;
  /** The artifact the page's work item has at a real path, which opens as that artifact's tab; null for none. */
  artifactAt(scope: WorkItemScope, real: string): string | null;
}

/**
 * Opens what a link in the page's selected conversation names, inside the conversation's folders: its own, each of its work item's sessions'
 * working folder and scratchpad, and its ticket's worktree and repository root; for a paired device, only the current
 * session's working folder and those checkouts. Open report's draft, which may lie outside them, opens as that one
 * file, and a file that is one of the work item's artifacts as that artifact.
 */
export function pageLocalFiles({ store, settings, model, providerRoots, volantFolder, artifactAt }: PageLocalFilesDeps): OpenLocal {
  return async (scope, target, paired) => {
    const ticketId = store.work.workItem(scope.workItemId)?.ticketId;
    const ticket = ticketId === undefined ? null : store.work.ticket(ticketId);
    const root = ticket === null ? null : ticketRoot(settings(), ticket);
    const worktree = ticketId === undefined ? null : (store.work.worktreeFor(ticketId)?.path ?? null);
    // A reported worktree may belong to another repository than the ticket's root names, so its own main checkout counts too.
    const checkouts = [worktree, worktree === null ? null : await mainCheckout(worktree), root !== null && 'root' in root ? root.root : null];
    const row = listedRow(model(), { workItemId: scope.workItemId });
    const report = row === null ? null : pageReportOf(row);

    return openPageFile({ ...localRoots(scope, store.sessions.sessionsFor(scope.workItemId), scope.sessionId, paired, checkouts, providerRoots), files: report === null ? [] : [report], never: [volantFolder] }, target, (real) => artifactAt(scope, real));
  };
}

/**
 * Why a target is not read: on a paired device, what it may read; on this computer, that it is outside the conversation's folders. A page with no
 * work item open has no folders, so it is answered the same.
 */
const notFound = (remote: boolean) => ({ status: 404 as const, body: { error: remote ? LOCAL_FILES_PAIRED_ONLY : 'No such file in this conversation’s folders.' } });
const outside = (_why: unknown, { remote }: { remote: boolean }) => notFound(remote);

/**
 * Opens the target for the scope the router checked, and once more in the page's scope now when that scope or the session it shows, which
 * decides where a paired device may read, moved while it opened but the page still shows the work item (`readInScope`); a file not answered is
 * closed. With `shown` (`shownIn`), the file is answered only from the session and folder the page named, so a picture's address never gets
 * another session's file.
 */
async function openChecked(open: OpenLocal, scope: WorkItemScope, target: string, paired: boolean, shown?: string): Promise<LocalOpened | ScopeRefusal | null> {
  const opened = await readInScope(scope, (now) => open(now, target, paired), { session: true, drop: (found) => void found?.handle?.close() });

  if (!('value' in opened)) {
    return opened;
  }

  if (shown !== undefined && shown !== shownIn(opened.scope.sessionId, opened.scope.cwd ?? opened.scope.folder)) {
    void opened.value?.handle?.close();
    return scopeChanged();
  }

  return opened.value;
}

export function localFileRoutes(open: OpenLocal): RouteHandler[] {
  return [
    handleWorkItemRoute(LOCAL_FILE, async ({ path, shown }, scope, { remote }) => {
      const found = await openChecked(open, scope, path ?? '', remote, shown);

      if (found === null) {
        return notFound(remote);
      }

      if ('status' in found) {
        return found;
      }

      void found.handle?.close();

      // The page reads an open file tab again while it shows, sending this ETag, so an unchanged file answers 304.
      return { status: 200, body: found.view, etag: createHash('sha256').update(JSON.stringify(found.view)).digest('hex').slice(0, 32) };
    }, { refused: outside }),
    // A picture shows in an img, a PDF in a frame of the page, a recording or a video in its player. The bytes come from the handle the check
    // was made on.
    handleFileRoute(LOCAL_FILE_RAW, async ({ path, shown }, scope, { remote }) => {
      const found = await openChecked(open, scope, path ?? '', remote, shown);

      if (found === null) {
        return notFound(remote);
      }

      if ('status' in found) {
        return found;
      }

      const mime = rawMime(found.real);

      if (mime === null || found.handle === null || found.view.tooLarge || found.view.size === null) {
        void found.handle?.close();
        return { status: 404, body: { error: 'Only a picture, a PDF, a recording or a video is sent as a file.' } };
      }

      return { status: 200, body: null, file: { mime, handle: found.handle, size: found.view.size } };
    }, outside),
  ];
}
