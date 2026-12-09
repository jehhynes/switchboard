import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { PAGE_ASSETS } from '@volant/web';
import { PAGE_CSP, PUBLIC_PAGE_FILES, publicPageFile } from '../../access/pageAccess.js';
import { installDiffViewer, pageAsset } from '../pageAssets.js';

/** An extension's `dist/diff` as packages/web builds it: two files and the manifest naming them. */
function carried(build: string, text = 'export const x = 1;'): string {
  const dir = mkdtempSync(join(tmpdir(), 'vc-diff-dist-'));

  mkdirSync(join(dir, 'chunks'));
  writeFileSync(join(dir, 'diff.js'), text);
  writeFileSync(join(dir, 'chunks', 'ts-1.js'), 'export const ts = 1;');
  writeFileSync(join(dir, 'secret.txt'), 'not listed');
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ build, files: ['chunks/ts-1.js', 'diff.js'] }));
  return dir;
}

describe('the diff viewer in the Volant Code folder', () => {
  it('installs a build in a folder of its own and removes the build before it', () => {
    const volantFolder = mkdtempSync(join(tmpdir(), 'vc-diff-volant-'));
    const web = join(volantFolder, 'web');

    expect(installDiffViewer(carried('aaaaaaaaaaaaaaaa'), web)).toBe('aaaaaaaaaaaaaaaa');
    expect(readFileSync(join(web, 'diff', 'aaaaaaaaaaaaaaaa', 'chunks', 'ts-1.js'), 'utf8')).toBe('export const ts = 1;');
    expect(installDiffViewer(carried('bbbbbbbbbbbbbbbb'), web)).toBe('bbbbbbbbbbbbbbbb');
    expect(existsSync(join(web, 'diff', 'aaaaaaaaaaaaaaaa'))).toBe(false);
    expect(existsSync(join(web, 'diff', 'bbbbbbbbbbbbbbbb', 'diff.js'))).toBe(true);
  });

  it('installs nothing from a dist that carries no diff viewer, or a manifest with a bad build or file name', () => {
    const web = join(mkdtempSync(join(tmpdir(), 'vc-diff-volant-')), 'web');
    const badFile = carried('eeeeeeeeeeeeeeee');

    writeFileSync(join(badFile, 'manifest.json'), JSON.stringify({ build: 'eeeeeeeeeeeeeeee', files: ['../../server.js'] }));
    expect(installDiffViewer(join(web, 'none'), web)).toBeNull();
    expect(installDiffViewer(carried('../escape'), web)).toBeNull();
    expect(installDiffViewer(badFile, web)).toBeNull();
    expect(existsSync(join(web, 'diff'))).toBe(false);
  });

  it('serves only the files its manifest lists, gzipped too, and kept by the browser', () => {
    const volantFolder = mkdtempSync(join(tmpdir(), 'vc-diff-volant-'));

    installDiffViewer(carried('cccccccccccccccc', 'export const big = "' + 'x'.repeat(5000) + '";'), join(volantFolder, 'web'));

    const asset = pageAsset('diff/cccccccccccccccc/diff.js', volantFolder)!;

    expect(asset).toMatchObject({ mime: 'text/javascript; charset=utf-8', immutable: true });
    expect(gunzipSync(asset.gzip!).toString('utf8')).toBe(String(asset.body));
    expect(asset.gzip!.length).toBeLessThan(Buffer.byteLength(String(asset.body)));
    expect(pageAsset('diff/cccccccccccccccc/chunks/ts-1.js', volantFolder)).not.toBeNull();

    // A build named by the page but not installed is not remembered.
    expect(pageAsset('diff/ffffffffffffffff/diff.js', volantFolder)).toBeNull();

    for (const name of ['diff/cccccccccccccccc/secret.txt', 'diff/cccccccccccccccc/manifest.json', 'diff/cccccccccccccccc/../cccccccccccccccc/diff.js', 'diff/dddddddddddddddd/diff.js', 'diff/../web/diff.js', 'diff/cccccccccccccccc/missing.js']) {
      expect(pageAsset(name, volantFolder)).toBeNull();
    }
  });
});

describe('pageAsset', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'server-page-'));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("serves the page's own files and Mermaid from the Volant Code folder, and nothing else", () => {
    expect(pageAsset('index.html', dir)?.mime).toBe('text/html; charset=utf-8');
    expect(Buffer.isBuffer(pageAsset(PAGE_ASSETS['codicon.ttf']!.hashed!, dir)?.body)).toBe(true);
    // VS Code's Seti file icons, with their licence in the mapping.
    expect(pageAsset('seti.woff', dir)?.mime).toBe('font/woff');
    expect((pageAsset('seti.woff', dir)?.body as Buffer).subarray(0, 4).toString()).toBe('wOFF');
    expect(JSON.parse(String(pageAsset('file-icons.json', dir)?.body)).license).toContain('Copyright (c) 2014 Jesse Weed');
    // Every file served without a sign-in is one of the page's own.
    expect([...PUBLIC_PAGE_FILES].filter((name) => pageAsset(name, dir) === null)).toEqual([]);
    // Every icon the manifest and the page's head name is served without a sign-in, and nothing outside icons/ that only looks like one.
    const named = [
      ...(JSON.parse(String(pageAsset('manifest.webmanifest', dir)!.body)) as { icons: Array<{ src: string }> }).icons.map((icon) => icon.src),
      ...[...String(pageAsset('index.html', dir)!.body).matchAll(/<link rel="(?:icon|apple-touch-icon)"[^>]* href="([^"]+)"/g)].map((match) => match[1]!),
    ];
    expect(named).toEqual(expect.arrayContaining(['icons/icon-16.png', 'icons/icon-512.png', 'icons/maskable-512.png', 'favicon.ico', 'icons/apple-touch-icon-180.png']));
    expect(named.filter((name) => !publicPageFile(name) || pageAsset(name, dir) === null)).toEqual([]);
    expect(publicPageFile('icons/../page.js')).toBe(false);
    expect(publicPageFile('page.js')).toBe(false);
    expect(pageAsset('mermaid.min.js', dir)).toBeNull();
    mkdirSync(join(dir, 'web'));
    writeFileSync(join(dir, 'web', 'mermaid.min.js'), 'mermaid');
    expect(String(pageAsset('mermaid.min.js', dir)?.body)).toBe('mermaid');
    expect(pageAsset('xterm.css', dir)).toBeNull();
    expect(pageAsset('toString', dir)).toBeNull();
    expect(pageAsset('../server.json', dir)).toBeNull();
  });

  it('serves each shell file for good, gzipped, under the hashed name the page loads it by, which the page names with its boot script allowed by its hash', () => {
    const page = String(pageAsset('index.html', dir)?.body);

    for (const name of ['page.js', 'page.css', 'theme.css', 'codicon.css', 'codicon.ttf']) {
      const hashed = PAGE_ASSETS[name]!.hashed!;
      const shell = pageAsset(hashed, dir)!;

      expect(hashed).toMatch(new RegExp(`^${name.replace(/\.(\w+)$/, '')}-[0-9a-f]{16}\\.${name.split('.').pop()}$`));
      expect(shell.immutable).toBe(true);
      expect(gunzipSync(shell.gzip!).equals(Buffer.from(shell.body as string | Buffer))).toBe(true);
      // Hashed assets have no plain-name alias.
      expect(pageAsset(name, dir)).toBeNull();

      if (name !== 'codicon.ttf') {
        expect(page).toContain(`"${hashed}"`);
      }
    }

    // The console's script and xterm.js's styles, loaded only when a console first shows, are served for good under their hashed names too.
    for (const name of ['console.js', 'xterm.css']) {
      const asset = pageAsset(PAGE_ASSETS[name]!.hashed!, dir)!;

      expect(asset.immutable).toBe(true);
      expect(asset.body).toBe(PAGE_ASSETS[name]!.body);
    }
    expect(String(pageAsset(PAGE_ASSETS['codicon.css']!.hashed!, dir)?.body)).toContain(`url("./${PAGE_ASSETS['codicon.ttf']!.hashed!}")`);

    const boot = /<script>([\s\S]*?)<\/script>/.exec(page)![1]!;

    expect(PAGE_CSP).toContain(`script-src 'self' 'sha256-${createHash('sha256').update(boot).digest('base64')}'`);
    expect(pageAsset('page-0123456789abcdef.js', dir)).toBeNull();
  });
});
