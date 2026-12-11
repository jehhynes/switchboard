import { mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_BACKGROUND_BYTES } from '@volant/shared/routes/backgroundRoutes';
import { BackgroundImage, backgroundImages, backgroundRoutes } from '../background.js';

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('first')]);
const WEBP = Buffer.from('RIFF\x10\x00\x00\x00WEBPVP8 second');
let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'server-background-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
});

function image() {
  const changes: Array<string | null> = [];
  const background: BackgroundImage = new BackgroundImage(dir, 'dark', () => changes.push(background.version()));

  return { background, changes };
}

describe('the background image', () => {
  it('keeps one picture as background-<scheme>.<type>, the new one in place of the old, with a version of its own, telling each change', () => {
    const { background, changes } = image();

    expect(background.version()).toBeNull();
    expect(background.file()).toBeNull();

    const first = background.set('dusk.png', PNG);
    const second = background.set('dawn.webp', WEBP);

    expect(readdirSync(dir)).toEqual(['background-dark.webp']);
    expect(readFileSync(join(dir, 'background-dark.webp'))).toEqual(WEBP);
    expect(background.file()).toEqual({ bytes: WEBP, mime: 'image/webp', version: background.version() });
    expect(changes).toEqual(['version' in first ? first.version : 'none', 'version' in second ? second.version : 'none']);
    expect(changes[0]).not.toBe(changes[1]);
    // The same picture again has the same version.
    expect(background.set('again.png', PNG)).toEqual(first);
  });

  it('reads the picture already in the folder at start, under the version it had', () => {
    const { background } = image();
    const set = background.set('dusk.png', PNG);

    expect(new BackgroundImage(dir, 'dark', () => {}).version()).toBe('version' in set ? set.version : null);
  });

  it('refuses an empty file, a larger one, a GIF and a file that is no picture, naming the file and keeping the picture before', () => {
    const { background, changes } = image();

    background.set('dusk.png', PNG);

    const before = background.version();

    expect(background.set('empty.png', Buffer.alloc(0))).toEqual({ error: 'empty.png is empty.' });
    expect(background.set('huge.png', Buffer.concat([PNG, Buffer.alloc(MAX_BACKGROUND_BYTES)]))).toEqual({ error: 'huge.png is larger than 10 MB.' });
    expect(background.set('moving.gif', Buffer.from('GIF89a....'))).toEqual({ error: 'moving.gif is not a PNG, JPEG or WebP image.' });
    expect(background.set('', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toEqual({ error: 'The file is not a PNG, JPEG or WebP image.' });
    expect(readdirSync(dir)).toEqual(['background-dark.png']);
    expect(background.version()).toBe(before);
    expect(changes).toHaveLength(1);
  });

  it('removes the picture and tells of it once, leaving other files in the folder', () => {
    const { background, changes } = image();

    writeFileSync(join(dir, 'settings.json'), '{}');
    background.set('dusk.png', PNG);
    background.remove();
    background.remove();

    expect(readdirSync(dir)).toEqual(['settings.json']);
    expect(background.version()).toBeNull();
    expect(changes).toHaveLength(2);
    expect(changes[1]).toBeNull();
  });

  it('reads the newest picture at start when a failed clean-up left an older one beside it', () => {
    writeFileSync(join(dir, 'background-dark.png'), PNG);
    writeFileSync(join(dir, 'background-dark.webp'), WEBP);
    utimesSync(join(dir, 'background-dark.png'), new Date(2026, 0, 1), new Date(2026, 0, 1));

    expect(new BackgroundImage(dir, 'dark', () => {}).file()?.mime).toBe('image/webp');
  });

  it('serves the bytes of the version it names, and a new picture can be set while one is being served', async () => {
    const { background } = image();
    const second = Buffer.concat([PNG, Buffer.from('second')]);
    const light = new BackgroundImage(dir, 'light', () => {});

    background.set('dusk.png', PNG);

    const route = backgroundRoutes({ light, dark: background })[0]!;
    const asked = route.answer({ scheme: 'dark' }, { key: 'page-1', remote: false } as never);

    expect(background.set('dawn.png', second)).toEqual({ version: background.version() });

    const first = (await asked) as { status: number; etag?: string; file?: { bytes: Buffer } };
    const next = (await route.answer({ scheme: 'dark' }, { key: 'page-1', remote: false } as never)) as typeof first;

    expect([first.status, first.etag === `"${background.version()}"` ? second : PNG]).toEqual([200, first.file!.bytes]);
    expect([next.etag, next.file!.bytes]).toEqual([`"${background.version()}"`, second]);
  });
});

describe("each colour scheme's background image", () => {
  it('keeps each scheme its own picture, setting and removing one without touching the other', () => {
    const changed: string[] = [];
    const images = backgroundImages(dir, () => changed.push('changed'));

    images.light.set('dawn.webp', WEBP);
    images.dark.set('dusk.png', PNG);

    expect(readdirSync(dir).sort()).toEqual(['background-dark.png', 'background-light.webp']);
    expect([images.light.file()?.bytes, images.dark.file()?.bytes]).toEqual([WEBP, PNG]);

    images.light.remove();

    expect(readdirSync(dir)).toEqual(['background-dark.png']);
    expect([images.light.version(), images.dark.file()?.bytes]).toEqual([null, PNG]);
    expect(changed).toHaveLength(3);
  });

  it('makes the one background from before the schemes the dark scheme\'s, once, leaving light empty', () => {
    const lines: string[] = [];

    writeFileSync(join(dir, 'background.png'), PNG);

    const images = backgroundImages(dir, () => {}, (line) => lines.push(line));

    expect(readdirSync(dir)).toEqual(['background-dark.png']);
    expect([images.dark.file()?.bytes, images.light.file()]).toEqual([PNG, null]);
    expect(lines).toEqual(["background: moved background.png to background-dark.png, the dark scheme's image."]);

    // A later start finds nothing to move.
    backgroundImages(dir, () => {}, (line) => lines.push(line));
    expect(lines).toHaveLength(1);
  });

  it('deletes a background from before the schemes that the dark one replaces, so none moves in after the dark one is removed', () => {
    writeFileSync(join(dir, 'background.png'), PNG);
    writeFileSync(join(dir, 'background-dark.webp'), WEBP);

    const images = backgroundImages(dir, () => {});

    expect(readdirSync(dir)).toEqual(['background-dark.webp']);
    expect(images.dark.file()?.bytes).toEqual(WEBP);
    images.dark.remove();
    expect(backgroundImages(dir, () => {}).dark.file()).toBeNull();
  });

  it('moves the newest of several backgrounds from before the schemes and deletes the rest', () => {
    writeFileSync(join(dir, 'background.png'), PNG);
    writeFileSync(join(dir, 'background.webp'), WEBP);
    utimesSync(join(dir, 'background.png'), new Date(2026, 0, 1), new Date(2026, 0, 1));

    expect(backgroundImages(dir, () => {}).dark.file()?.bytes).toEqual(WEBP);
    expect(readdirSync(dir)).toEqual(['background-dark.webp']);
  });

  it("serves, sets and removes the scheme each request names, and refuses one that names no scheme", async () => {
    const images = backgroundImages(dir, () => {});
    const [served, upload, remove] = backgroundRoutes(images);
    const context = { key: 'page-1', remote: false } as never;

    expect(await upload!.answer({ scheme: 'light', name: 'dawn.webp' }, context, WEBP)).toMatchObject({ status: 200 });
    expect(await served!.answer({ scheme: 'light' }, context)).toMatchObject({ status: 200, file: { mime: 'image/webp', bytes: WEBP } });
    expect(await served!.answer({ scheme: 'dark' }, context)).toEqual({ status: 404, body: { error: 'No dark background image is set.' } });

    for (const query of [{}, { scheme: 'sepia' }]) {
      expect(await served!.answer(query, context)).toMatchObject({ status: 400, body: { error: 'Expected scheme (light or dark) and v.' } });
      expect(await upload!.answer({ ...query, name: 'dawn.webp' }, context, WEBP)).toMatchObject({ status: 400 });
      expect(await remove!.answer(query, context)).toMatchObject({ status: 400 });
    }

    expect(await remove!.answer({ scheme: 'dark' }, context)).toMatchObject({ status: 200, body: { removed: true } });
    expect(images.light.version()).not.toBeNull();
    expect(await remove!.answer({ scheme: 'light' }, context)).toMatchObject({ status: 200, body: { removed: true } });
    expect(readdirSync(dir)).toEqual([]);
  });
});
