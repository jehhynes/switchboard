import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { artifactFile, artifactMime } from '../artifactFiles.js';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'server-page-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('artifactFile', () => {
  it('serves a file inside the artifact folder and refuses names and links that leave it', () => {
    const folder = join(dir, 'w1');

    mkdirSync(join(folder, 'chat', 'page'), { recursive: true });
    mkdirSync(join(dir, 'outside'));
    writeFileSync(join(folder, 'chat', 'page.html'), '<p>hi</p>');
    writeFileSync(join(folder, 'chat', 'page', 'pic.svg'), '<svg/>');
    writeFileSync(join(folder, 'chat', 'notes.md'), '# n');
    writeFileSync(join(folder, 'chat', 'run.log'), 'line');
    writeFileSync(join(folder, 'chat', 'blob.bin'), 'x');
    writeFileSync(join(dir, 'outside', 'secret.md'), 'secret');
    symlinkSync(join(dir, 'outside'), join(folder, 'chat', 'link'), 'junction');

    expect(artifactFile(folder, 'chat/page.html')).toMatchObject({ mime: 'text/html; charset=utf-8', sandboxed: true });
    expect(artifactFile(folder, 'chat/page/pic.svg')).toMatchObject({ mime: 'image/svg+xml', sandboxed: true });
    expect(artifactFile(folder, 'chat/notes.md')).toMatchObject({ sandboxed: false });
    // Text, data and code are plain text, which a new window shows; an unknown file stays a sandboxed download.
    expect(artifactFile(folder, 'chat/run.log')).toMatchObject({ mime: 'text/plain; charset=utf-8', sandboxed: false });
    expect(artifactFile(folder, 'chat/blob.bin')).toMatchObject({ mime: 'application/octet-stream', sandboxed: true });
    // A font runs nothing, so it goes out under its font type with no sandbox.
    expect(['ttf', 'OTF', 'woff', 'woff2'].map((ext) => artifactMime(`chat/page/icons.${ext}`))).toEqual(['font/ttf', 'font/otf', 'font/woff', 'font/woff2'].map((mime) => ({ mime, sandboxed: false })));
    expect(artifactFile(folder, '../outside/secret.md')).toBeNull();
    expect(artifactFile(folder, 'chat/link/secret.md')).toBeNull();
    expect(artifactFile(folder, 'chat/.hidden')).toBeNull();
    expect(artifactFile(folder, 'chat')).toBeNull();
    expect(artifactFile(folder, 'chat/missing.md')).toBeNull();
  });

  it("serves a used file whose name has spaces, # or other letters, and refuses a stream, a backslash, a trailing dot or space, or a Windows device", () => {
    const folder = join(dir, 'w2');

    mkdirSync(join(folder, 'chat', 'report'), { recursive: true });
    writeFileSync(join(folder, 'chat', 'report', 'my shot #1 (é).png'), 'png');
    writeFileSync(join(folder, 'chat', 'report', 'a.png'), 'png');

    expect(artifactFile(folder, 'chat/report/my shot #1 (é).png')).toMatchObject({ mime: 'image/png' });

    for (const name of ['chat/report/a.png:x', 'chat/report\\a.png', 'chat\\..\\..\\w1/chat/notes.md', 'chat/report/a.png.', 'chat/report/a.png ', 'chat/report/NUL.png', 'chat/report/con', 'chat/report/COM1.txt', 'chat/./report/a.png', 'chat//report/a.png', 'chat/report/\x01a.png']) {
      expect(artifactFile(folder, name), name).toBeNull();
    }
  });
});
