// The page's background images (Settings' Appearance): one picture per colour scheme in the Volant Code folder, each shown behind the page on every
// device while the device shows that scheme. The page uploads or removes each, and loads it by `BACKGROUND_IMAGE`'s address with its scheme and the
// version its settings name, so each change reaches every page.
import { COMMAND_MS, PAGE_COMMAND_PATH, UPLOAD_MS } from './route.js';
import type { FileRoute, Route, UploadRoute } from './route.js';
import { absentOr, expecting, objectOf, oneOf, stringSchema, trueSchema } from './schema.js';
import { BACKGROUND_SCHEMES } from '../settings/backgroundScheme.js';
import type { BackgroundScheme } from '../settings/backgroundScheme.js';

const schemeSchema = oneOf<BackgroundScheme>(...BACKGROUND_SCHEMES);

/** The largest background image the server takes. */
export const MAX_BACKGROUND_BYTES = 10 * 1024 * 1024;

/**
 * A scheme's background image's bytes under its media type, with its version as its `ETag`; 404 with none. `v`, the version the page's settings
 * name, only makes each version's address its own, so a browser never shows an older one from its cache.
 */
export const BACKGROUND_IMAGE: FileRoute<{ scheme: BackgroundScheme; v?: string }> = {
  method: 'GET',
  path: `${PAGE_COMMAND_PATH}background`,
  input: expecting('Expected scheme (light or dark) and v.', objectOf<{ scheme: BackgroundScheme; v?: string }>({ scheme: schemeSchema, v: absentOr(stringSchema) })),
  response: 'file',
  sandbox: 'svg',
  access: { localOnly: false, scope: 'none' },
};

/** An uploaded background image's version. */
export interface BackgroundSet {
  version: string;
}

/**
 * Sets a scheme's background image from a file's bytes: a PNG, JPEG or WebP picture, known by its first bytes, at most `MAX_BACKGROUND_BYTES`,
 * in place of the one before. 400 for any other file and 413 for a larger one, each with why; `name` names the file in a refusal.
 */
export const BACKGROUND_UPLOAD: UploadRoute<{ scheme: BackgroundScheme; name: string }, BackgroundSet> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}background-upload`,
  input: expecting('Expected pageKey, scheme (light or dark) and name.', objectOf<{ scheme: BackgroundScheme; name: string }>({ scheme: schemeSchema, name: stringSchema })),
  request: 'bytes',
  maxBytes: MAX_BACKGROUND_BYTES,
  response: objectOf<BackgroundSet>({ version: stringSchema }),
  access: { localOnly: false, scope: 'page' },
  timeoutMs: UPLOAD_MS,
};

/** Removes a scheme's background image; the same answer when it has none. */
export const BACKGROUND_REMOVE: Route<{ scheme: BackgroundScheme }, { removed: true }> = {
  method: 'POST',
  path: `${PAGE_COMMAND_PATH}background-remove`,
  input: expecting('Expected scheme (light or dark).', objectOf<{ scheme: BackgroundScheme }>({ scheme: schemeSchema })),
  response: objectOf<{ removed: true }>({ removed: trueSchema }),
  access: { localOnly: false, scope: 'page' },
  timeoutMs: COMMAND_MS,
};
