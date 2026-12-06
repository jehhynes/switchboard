// The page's local file routes (architecture.md § Web page, Local files): a file's or folder's view, and a picture's, PDF's, recording's or
// video's bytes, read for the page key's selected conversation.
import { createHash } from 'node:crypto';
import { LOCAL_FILE, LOCAL_FILE_RAW } from '@switchboard/core/fileRoutes';
import { handleFileRoute, handleRoute } from '../routes/routeHandler.js';
import type { RouteHandler } from '../routes/routeHandler.js';
import { LOCAL_FILES_PAIRED_ONLY, rawMime } from './localFiles.js';
import type { LocalOpened } from './localFiles.js';

/**
 * Opens a local file or folder a link in the page's selected conversation names, by its real path, only inside that conversation's folders and
 * scratchpads, or for a paired device (`paired`) only a file inside its current session's working folder and checkouts; null for any other.
 */
export type OpenLocal = (key: string, target: string, paired: boolean) => Promise<LocalOpened | null>;

/** Why a target is not read: on a paired device, what it may read; on this computer, that it is outside the conversation's folders. */
const notFound = (remote: boolean) => ({ status: 404 as const, body: { error: remote ? LOCAL_FILES_PAIRED_ONLY : 'No such file in this conversation’s folders.' } });

export function localFileRoutes(open: OpenLocal): RouteHandler[] {
  return [
    handleRoute(LOCAL_FILE, async ({ path }, { key, remote }) => {
      const found = await open(key, path ?? '', remote);

      if (found === null) {
        return notFound(remote);
      }

      void found.handle?.close();
      // The page reads an open file tab again while it shows, sending this ETag, so an unchanged file answers 304.
      return { status: 200, body: found.view, etag: createHash('sha256').update(JSON.stringify(found.view)).digest('hex').slice(0, 32) };
    }),
    // A picture shows in an img, a PDF in a frame of the page, a recording or a video in its player. The bytes come from the handle the check
    // was made on.
    handleFileRoute(LOCAL_FILE_RAW, async ({ path }, { key, remote }) => {
      const found = await open(key, path ?? '', remote);

      if (found === null) {
        return notFound(remote);
      }

      const mime = rawMime(found.real);

      if (mime === null || found.handle === null || found.view.tooLarge || found.view.size === null) {
        void found.handle?.close();
        return { status: 404, body: { error: 'Only a picture, a PDF, a recording or a video is sent as a file.' } };
      }

      return { status: 200, body: null, file: { mime, handle: found.handle, size: found.view.size } };
    }),
  ];
}
