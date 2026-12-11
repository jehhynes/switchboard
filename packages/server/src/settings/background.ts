// The page's background images: one picture per colour scheme in the Volant Code folder, `background-<light|dark>.<png|jpg|webp>`, which the
// page shows behind its panes on every device while the device shows that scheme. Each version, a hash of its bytes, goes to every page with the
// view settings, so each loads the new picture.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BACKGROUND_IMAGE, BACKGROUND_REMOVE, BACKGROUND_UPLOAD, MAX_BACKGROUND_BYTES } from '@volant/shared/routes/backgroundRoutes';
import { BACKGROUND_SCHEMES } from '@volant/shared/settings/backgroundScheme';
import type { LogLevel } from '@volant/domain/contract/log';
import type { BackgroundScheme } from '@volant/shared/settings/backgroundScheme';
import { imageType } from '../conversation/uploads.js';
import { handlePageFile, handlePageUpload, handleRoute } from '../routes/routeHandler.js';
import type { ReplyTo, RouteHandler } from '../routes/routeHandler.js';

/** The picture types a background takes, by the extension it is written with. */
const MIME = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' } as const;

type Kind = keyof typeof MIME;

/** The names a scheme's background is written under; any other file in the folder is never touched. */
const nameOf = (scheme: BackgroundScheme): RegExp => new RegExp(`^background-${scheme}\\.(png|jpg|webp)$`);

/** The name the one background was written under before each scheme had its own. */
const OLD_NAME = /^background\.(png|jpg|webp)$/;

const versionOf = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex').slice(0, 16);

const modified = (folder: string, name: string): number => {
  try {
    return statSync(join(folder, name)).mtimeMs;
  } catch {
    return 0;
  }
};

/** The files in `folder` that `name` matches, newest first. */
const named = (folder: string, name: RegExp): string[] => {
  try {
    return readdirSync(folder)
      .filter((one) => name.test(one))
      .sort((a, b) => modified(folder, b) - modified(folder, a));
  } catch {
    return [];
  }
};

/**
 * One colour scheme's background image in `folder`: its kind, version and bytes, read once at start and kept as it is set and removed. The page
 * is served the kept bytes, so no read holds the file open, which on Windows would refuse the rename that sets a new one, and its bytes always
 * match its version.
 */
export class BackgroundImage {
  private current: { kind: Kind; version: string; bytes: Buffer } | null = null;
  private readonly name: RegExp;

  constructor(
    private readonly folder: string,
    readonly scheme: BackgroundScheme,
    /** Told after each change, so every page loads the new picture or drops it. */
    private readonly changed: () => void,
  ) {
    this.name = nameOf(scheme);

    // The newest, should a failed clean-up have left an older one beside it.
    const name = this.names()[0];

    if (name !== undefined) {
      try {
        const bytes = readFileSync(join(folder, name));

        this.current = { kind: this.name.exec(name)![1] as Kind, version: versionOf(bytes), bytes };
      } catch {
        // Unreadable, as the page will find it: no background.
      }
    }
  }

  /** The picture's version, or null with none. */
  version(): string | null {
    return this.current?.version ?? null;
  }

  /** The picture's bytes, media type and version, or null with none. */
  file(): { bytes: Buffer; mime: string; version: string } | null {
    return this.current === null ? null : { bytes: this.current.bytes, mime: MIME[this.current.kind], version: this.current.version };
  }

  /**
   * Makes `bytes` the background in place of the one before: a PNG, JPEG or WebP picture, known by its first bytes, at most 10 MB. Writes it
   * beside the old one first, so a failed write leaves the old one. Its version, or why not.
   */
  set(name: string, bytes: Uint8Array): { version: string } | { error: string } {
    const shown = name.trim() === '' ? 'The file' : name;
    const kind = imageType(bytes);

    if (bytes.length === 0) {
      return { error: `${shown} is empty.` };
    }

    if (bytes.length > MAX_BACKGROUND_BYTES) {
      return { error: `${shown} is larger than 10 MB.` };
    }

    if (kind === null || kind === 'gif') {
      return { error: `${shown} is not a PNG, JPEG or WebP image.` };
    }

    const file = `background-${this.scheme}.${kind}`;
    const target = join(this.folder, file);
    const partial = `${target}.partial`;

    writeFileSync(partial, bytes, { mode: 0o600 });
    renameSync(partial, target);
    this.current = { kind, version: versionOf(bytes), bytes: Buffer.from(bytes) };

    for (const old of this.names().filter((one) => one !== file)) {
      try {
        unlinkSync(join(this.folder, old));
      } catch {
        // Left behind, it is older than the new one, which a restart picks.
      }
    }

    this.changed();
    return { version: this.current.version };
  }

  /** Removes the background, if there is one. */
  remove(): void {
    for (const old of this.names()) {
      unlinkSync(join(this.folder, old));
    }

    if (this.current !== null) {
      this.current = null;
      this.changed();
    }
  }

  private names(): string[] {
    return named(this.folder, this.name);
  }
}

/** Each colour scheme's background image. */
export type BackgroundImages = Readonly<Record<BackgroundScheme, BackgroundImage>>;

/**
 * Each scheme's background image in `folder`. The newest background from before each scheme had its own, `background.<ext>`, first becomes the
 * dark scheme's, unless the dark scheme has one already; any other is deleted, so none moves in at a later start after the dark one is removed.
 * `log` tells of each move or deletion, or why it failed.
 */
export function backgroundImages(folder: string, changed: () => void, log: (line: string, level: LogLevel) => void = () => {}): BackgroundImages {
  const [newest, ...older] = named(folder, OLD_NAME);
  const left = named(folder, nameOf('dark')).length === 0 || newest === undefined ? older : [newest, ...older];

  if (newest !== undefined && left[0] !== newest) {
    const moved = `background-dark.${OLD_NAME.exec(newest)![1]!}`;

    try {
      renameSync(join(folder, newest), join(folder, moved));
      log(`background: moved ${newest} to ${moved}, the dark scheme's image.`, 'info');
    } catch (error) {
      log(`background: ${newest} was not moved to ${moved}: ${(error as Error).message}`, 'warn');
    }
  }

  for (const old of left) {
    try {
      unlinkSync(join(folder, old));
      log(`background: deleted ${old}, which the dark scheme's image replaces.`, 'info');
    } catch (error) {
      log(`background: ${old} was not deleted: ${(error as Error).message}`, 'warn');
    }
  }

  return Object.fromEntries(BACKGROUND_SCHEMES.map((scheme) => [scheme, new BackgroundImage(folder, scheme, changed)])) as Record<BackgroundScheme, BackgroundImage>;
}

/** Each scheme's background image's version, null with none. */
export const backgroundVersions = (images: BackgroundImages): Record<BackgroundScheme, string | null> => ({ light: images.light.version(), dark: images.dark.version() });

/** The background images' routes: each picture, read by any signed-in page, and its upload and removal, from any open page. */
export function backgroundRoutes(images: BackgroundImages): RouteHandler[] {
  return [
    handlePageFile(BACKGROUND_IMAGE, async ({ scheme }) => {
      const file = images[scheme].file();

      return file === null ? { status: 404, body: { error: `No ${scheme} background image is set.` } } : { status: 200, body: null, file: { mime: file.mime, bytes: file.bytes }, etag: `"${file.version}"` };
    }),
    handlePageUpload(BACKGROUND_UPLOAD, async ({ scheme, name }, bytes) => {
      try {
        const set = images[scheme].set(name, bytes);

        return 'error' in set ? { status: 400, body: set } : { status: 200, body: set };
      } catch (error) {
        return { status: 500, body: { error: `${name === '' ? 'The image' : name} was not saved: ${(error as Error).message}` } };
      }
    }),
    handleRoute(BACKGROUND_REMOVE, async ({ scheme }): Promise<ReplyTo<typeof BACKGROUND_REMOVE>> => {
      try {
        images[scheme].remove();
        return { status: 200, body: { removed: true } };
      } catch (error) {
        return { status: 500, body: { error: `The ${scheme} background image was not removed: ${(error as Error).message}` } };
      }
    }),
  ];
}
