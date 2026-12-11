// The page's background image (Settings' Background image): one picture in the Volant Code folder, shown behind the page on every device. The
// page uploads or removes it, and loads it by `BACKGROUND_IMAGE`'s address with the version its settings name, so each change reaches every page.
import { COMMAND_MS, PAGE_COMMAND_PATH, UPLOAD_MS } from './route.js';
import type { FileRoute, Route, UploadRoute } from './route.js';
import { absentOr, expecting, objectOf, stringSchema, trueSchema } from './schema.js';
import type { Schema } from './schema.js';

/** The largest background image the server takes. */
export const MAX_BACKGROUND_BYTES = 10 * 1024 * 1024;

/**
 * The background image's bytes under its media type, with its version as its `ETag`; 404 with none. `v`, the version the page's settings name,
 * only makes each version's address its own, so a browser never shows an older one from its cache.
 */
export const BACKGROUND_IMAGE: FileRoute<{ v?: string }> = {
  method: 'GET',
  path: `${PAGE_COMMAND_PATH}background`,
  input: expecting('Expected v.', objectOf<{ v?: string }>({ v: absentOr(stringSchema) })),
  response: 'file',
  sandbox: 'svg',
  access: { localOnly: false, scope: 'none' },
};

/** An uploaded background image's version. */
export interface BackgroundSet {
  version: string;
}

/**
 * Sets the background image from a file's bytes: a PNG, JPEG or WebP picture, known by its first bytes, at most `MAX_BACKGROUND_BYTES`, in place
 * of the one before. 400 for any other file and 413 for a larger one, each with why; `name` names the file in a refusal.
 */
export const BACKGROUND_UPLOAD: UploadRoute<{ name: string }, BackgroundSet> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}background-upload`,
  input: expecting('Expected pageKey and name.', objectOf<{ name: string }>({ name: stringSchema })),
  request: 'bytes',
  maxBytes: MAX_BACKGROUND_BYTES,
  response: objectOf<BackgroundSet>({ version: stringSchema }),
  access: { localOnly: false, scope: 'page' },
  timeoutMs: UPLOAD_MS,
};

const nothing: Schema<Record<string, never>> = { parse: () => ({ value: {} }) };

/** Removes the background image; the same answer when there is none. */
export const BACKGROUND_REMOVE: Route<Record<string, never>, { removed: true }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}background-remove`,
  input: nothing,
  response: objectOf<{ removed: true }>({ removed: trueSchema }),
  access: { localOnly: false, scope: 'page' },
  timeoutMs: COMMAND_MS,
};
