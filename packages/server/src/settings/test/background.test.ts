import { mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MAX_BACKGROUND_BYTES } from '@volant/shared/routes/backgroundRoutes';
import { BackgroundImage, backgroundRoutes } from '../background.js';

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
  const background: BackgroundImage = new BackgroundImage(dir, () => changes.push(background.version()));

  return { background, changes };
}

describe('the background image', () => {
  it('keeps one picture as background.<type>, the new one in place of the old, with a version of its own, telling each change', () => {
    const { background, changes } = image();

    expect(background.version()).toBeNull();
    expect(background.file()).toBeNull();

    const first = background.set('dusk.png', PNG);
    const second = background.set('dawn.webp', WEBP);

    expect(readdirSync(dir)).toEqual(['background.webp']);
    expect(readFileSync(join(dir, 'background.webp'))).toEqual(WEBP);
    expect(background.file()).toEqual({ bytes: WEBP, mime: 'image/webp', version: background.version() });
    expect(changes).toEqual(['version' in first ? first.version : 'none', 'version' in second ? second.version : 'none']);
    expect(changes[0]).not.toBe(changes[1]);
    // The same picture again has the same version.
    expect(background.set('again.png', PNG)).toEqual(first);
  });

  it('reads the picture already in the folder at start, under the version it had', () => {
    const { background } = image();
    const set = background.set('dusk.png', PNG);

    expect(new BackgroundImage(dir, () => {}).version()).toBe('version' in set ? set.version : null);
  });

  it('refuses an empty file, a larger one, a GIF and a file that is no picture, naming the file and keeping the picture before', () => {
    const { background, changes } = image();

    background.set('dusk.png', PNG);

    const before = background.version();

    expect(background.set('empty.png', Buffer.alloc(0))).toEqual({ error: 'empty.png is empty.' });
    expect(background.set('huge.png', Buffer.concat([PNG, Buffer.alloc(MAX_BACKGROUND_BYTES)]))).toEqual({ error: 'huge.png is larger than 10 MB.' });
    expect(background.set('moving.gif', Buffer.from('GIF89a....'))).toEqual({ error: 'moving.gif is not a PNG, JPEG or WebP image.' });
    expect(background.set('', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toEqual({ error: 'The file is not a PNG, JPEG or WebP image.' });
    expect(readdirSync(dir)).toEqual(['background.png']);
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
    writeFileSync(join(dir, 'background.png'), PNG);
    writeFileSync(join(dir, 'background.webp'), WEBP);
    utimesSync(join(dir, 'background.png'), new Date(2026, 0, 1), new Date(2026, 0, 1));

    expect(new BackgroundImage(dir, () => {}).file()?.mime).toBe('image/webp');
  });

  it('serves the bytes of the version it names, and a new picture can be set while one is being served', async () => {
    const { background } = image();
    const second = Buffer.concat([PNG, Buffer.from('second')]);

    background.set('dusk.png', PNG);

    const route = backgroundRoutes(background)[0]!;
    const asked = route.answer({}, { key: 'page-1', remote: false } as never);

    expect(background.set('dawn.png', second)).toEqual({ version: background.version() });

    const first = (await asked) as { status: number; etag?: string; file?: { bytes: Buffer } };
    const next = (await route.answer({}, { key: 'page-1', remote: false } as never)) as typeof first;

    expect([first.status, first.etag === `"${background.version()}"` ? second : PNG]).toEqual([200, first.file!.bytes]);
    expect([next.etag, next.file!.bytes]).toEqual([`"${background.version()}"`, second]);
  });
});
