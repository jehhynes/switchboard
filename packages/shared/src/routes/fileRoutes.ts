// The page's reads of a local file a link names and of the shown work item's artifacts.
// A local file's input is its query, the target as the link named it; the server's handler checks where it may read.
import { PAGE_COMMAND_PATH, READ_MS } from './route.js';
import type { ArtifactRoute, FileRoute, Route } from './route.js';
import { absentOr, arrayOf, booleanSchema, nullOr, numberSchema, objectOf, oneOf, stringSchema, viewOf } from './schema.js';

export type LocalKind = 'text' | 'markdown' | 'image' | 'pdf' | 'audio' | 'video' | 'binary' | 'dir';

export interface LocalEntry {
  name: string;
  dir: boolean;
}

/** A local file or folder as the page shows it. `path` is its real path with forward slashes. */
export interface LocalFileView {
  path: string;
  name: string;
  kind: LocalKind;
  contents: string | null;
  tooLarge: boolean;
  size: number | null;
  entries: LocalEntry[] | null;
  /** The folder had more entries than the listing holds. */
  more: boolean;
  /** The file's modification time in epoch milliseconds, which the file viewer's head shows and a picture's address carries, so a change to a file sent as bytes changes the view; null for a folder. */
  modified: number | null;
  /** The work item's artifact this file is, by real path (`openPageFile`), so the page shows that artifact's tab in place of a file tab. */
  artifact?: string;
}

/**
 * A link's target: a `file:` URI's path, an absolute path or a path relative to the session's working folder; with `shown`, the session and
 * folder the page showed as it asked (`shownIn`), whose read is refused once the page shows another, as a reply's picture is.
 */
export type LocalQuery = { path?: string; shown?: string };

/** The session and folder a page shows, as `LocalQuery.shown` names them: the session, else none, and the folder its relative paths resolve in. */
export const shownIn = (sessionId: string | null, cwd: string | null): string => `${sessionId ?? ''}\n${cwd ?? ''}`;

const localQuery = objectOf<LocalQuery>({ path: absentOr(stringSchema), shown: absentOr(stringSchema) });
const page = { localOnly: false, scope: 'work-item' } as const;

/**
 * `GET local-file`: a local file's view, or a folder's entries, with an `ETag`. 404 for a target outside the conversation's folders, or on a
 * paired device outside its session's working folder and checkouts.
 */
export const LOCAL_FILE: Route<LocalQuery, LocalFileView, 'GET'> = {
  method: 'GET',
  path: `${PAGE_COMMAND_PATH}local-file`,
  input: localQuery,
  response: viewOf<LocalFileView>({
    path: stringSchema,
    name: stringSchema,
    kind: oneOf('text', 'markdown', 'image', 'pdf', 'audio', 'video', 'binary', 'dir'),
    contents: nullOr(stringSchema),
    tooLarge: booleanSchema,
    size: nullOr(numberSchema),
    entries: nullOr(arrayOf(objectOf<LocalEntry>({ name: stringSchema, dir: booleanSchema }))),
    more: booleanSchema,
    modified: nullOr(numberSchema),
    artifact: absentOr(stringSchema),
  }),
  access: page,
  timeoutMs: READ_MS,
};

/** `GET local-file-raw`: the bytes of a picture, a PDF, a recording or a video `local-file` would read. 404 for any other file. */
export const LOCAL_FILE_RAW: FileRoute<LocalQuery> = {
  method: 'GET',
  path: `${PAGE_COMMAND_PATH}local-file-raw`,
  input: localQuery,
  response: 'file',
  sandbox: 'svg',
  access: page,
};

/** `GET artifact/<page key>/<name>`: an artifact's file, or a file it uses. 404 for any other name. */
export const ARTIFACT: ArtifactRoute = {
  method: 'GET',
  path: `${PAGE_COMMAND_PATH}artifact/`,
  input: objectOf<{ name: string }>({ name: stringSchema }),
  response: 'artifact',
  access: { scope: 'work-item' },
};

export interface ArtifactView {
  path: string;
  owner: string;
  kind: string;
  title: string;
  ext: string;
  type: 'markdown' | 'html' | 'image' | 'audio' | 'video' | 'file';
  updatedAt: number;
  /** For a file outside the artifact folder that an artifact tag named, its real path. */
  file?: string;
}

export const artifactSchema = viewOf<ArtifactView>({ path: stringSchema, title: stringSchema, updatedAt: numberSchema, type: oneOf('markdown', 'html', 'image', 'audio', 'video', 'file') });
