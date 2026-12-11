// The page's background image: one picture in the Volant Code folder, `background.<png|jpg|webp>`, which the page shows behind its panes on
// every device. Its version, a hash of its bytes, goes to every page with the view settings, so each loads the new picture.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { BACKGROUND_IMAGE, BACKGROUND_REMOVE, BACKGROUND_UPLOAD, MAX_BACKGROUND_BYTES } from '@volant/shared/routes/backgroundRoutes';
import { imageType } from '../conversation/uploads.js';
import { handlePageFile, handlePageUpload, handleRoute } from '../routes/routeHandler.js';
import type { ReplyTo, RouteHandler } from '../routes/routeHandler.js';

/** The picture types a background takes, by the extension it is written with. */
const MIME = { png: 'image/png', jpg: 'image/jpeg', webp: 'image/webp' } as const;

type Kind = keyof typeof MIME;

/** The names the background is written under; any other file in the folder is never touched. */
const NAME = /^background\.(png|jpg|webp)$/;

const versionOf = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex').slice(0, 16);

/**
 * The background image in `folder`: its kind, version and bytes, read once at start and kept as it is set and removed. The page is served the
 * kept bytes, so no read holds the file open, which on Windows would refuse the rename that sets a new one, and its bytes always match its version.
 */
export class BackgroundImage {
  private current: { kind: Kind; version: string; bytes: Buffer } | null = null;

  constructor(
    private readonly folder: string,
    /** Told after each change, so every page loads the new picture or drops it. */
    private readonly changed: () => void,
  ) {
    // The newest, should a failed clean-up have left an older one beside it.
    const name = this.names().sort((a, b) => this.modified(b) - this.modified(a))[0];

    if (name !== undefined) {
      try {
        const bytes = readFileSync(join(folder, name));

        this.current = { kind: NAME.exec(name)![1] as Kind, version: versionOf(bytes), bytes };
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

    const target = join(this.folder, `background.${kind}`);
    const partial = `${target}.partial`;

    writeFileSync(partial, bytes, { mode: 0o600 });
    renameSync(partial, target);
    this.current = { kind, version: versionOf(bytes), bytes: Buffer.from(bytes) };

    for (const old of this.names().filter((one) => one !== `background.${kind}`)) {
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

  private modified(name: string): number {
    try {
      return statSync(join(this.folder, name)).mtimeMs;
    } catch {
      return 0;
    }
  }

  private names(): string[] {
    try {
      return readdirSync(this.folder).filter((one) => NAME.test(one));
    } catch {
      return [];
    }
  }
}

/** The background's routes: the picture, read by any signed-in page, and its upload and removal, from any open page. */
export function backgroundRoutes(image: BackgroundImage): RouteHandler[] {
  return [
    handlePageFile(BACKGROUND_IMAGE, async () => {
      const file = image.file();

      return file === null ? { status: 404, body: { error: 'No background image is set.' } } : { status: 200, body: null, file: { mime: file.mime, bytes: file.bytes }, etag: `"${file.version}"` };
    }),
    handlePageUpload(BACKGROUND_UPLOAD, async ({ name }, bytes) => {
      try {
        const set = image.set(name, bytes);

        return 'error' in set ? { status: 400, body: set } : { status: 200, body: set };
      } catch (error) {
        return { status: 500, body: { error: `${name === '' ? 'The image' : name} was not saved: ${(error as Error).message}` } };
      }
    }),
    handleRoute(BACKGROUND_REMOVE, async (): Promise<ReplyTo<typeof BACKGROUND_REMOVE>> => {
      try {
        image.remove();
        return { status: 200, body: { removed: true } };
      } catch (error) {
        return { status: 500, body: { error: `The background image was not removed: ${(error as Error).message}` } };
      }
    }),
  ];
}
