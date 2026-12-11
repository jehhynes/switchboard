import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import * as built from '../dist/index.js';
import * as source from '@volant/web';

// Unit tests read the page's files from source.mjs, whose scripts substitute for their bundles (docs/testing.md); this checks the build's.
const SCRIPTS = ['page.js', 'console.js', 'sw.js'];
const LAZY = ['console.js', 'xterm.css', 'work-icons.json'];

describe('the built page', () => {
  it('carries the files the unit tests read from source, the same except for the scripts and the page that names them', () => {
    expect(Object.keys(built.PAGE_ASSETS)).toEqual(Object.keys(source.PAGE_ASSETS));
    expect(built.PAGE_SCRIPT_HASHES).toEqual(source.PAGE_SCRIPT_HASHES);

    for (const [name, asset] of Object.entries(source.PAGE_ASSETS)) {
      if (!SCRIPTS.includes(name) && name !== 'index.html') expect(built.PAGE_ASSETS[name], name).toEqual(asset);
    }

    // The page differs only by the name of its script.
    const html = built.PAGE_ASSETS['index.html']!.body;

    expect(html).toBe(source.PAGE_ASSETS['index.html']!.body.replaceAll(source.PAGE_ASSETS['page.js']!.hashed!, built.PAGE_ASSETS['page.js']!.hashed!));
    expect(html).not.toMatch(/\{\{(?!build)[^}]*\}\}/);
  });

  it('bundles each script, and names the diff viewer, the console, its styles and the shell files the build made', () => {
    const asset = (name: string) => built.PAGE_ASSETS[name]!;
    const diff = JSON.parse(readFileSync(join(__dirname, '../dist/diff/manifest.json'), 'utf8')) as { build: string; files: string[] };

    for (const name of SCRIPTS) {
      expect(asset(name).body, name).not.toContain('bundled by npm run build');
      expect(asset(name).body.length, name).toBeGreaterThan(1000);
    }

    expect(diff.files).toContain('diff.js');
    expect(asset('page.js').body).toContain(`/page/diff/${diff.build}/diff.js`);
    expect(asset('page.js').body).toContain(asset('console.js').hashed);
    expect(asset('page.js').body).toContain(asset('xterm.css').hashed);
    expect(asset('page.js').body).toContain(asset('work-icons.json').hashed);
    expect(asset('index.html').body).toContain(asset('page.js').hashed);

    // The service worker keeps the page, every shell file by its hashed name, the manifest and the icons.
    const worker = asset('sw.js').body;
    const kept = [
      '/page/',
      ...Object.entries(built.PAGE_ASSETS).filter(([name, one]) => one.hashed !== undefined && !LAZY.includes(name)).map(([, one]) => `/page/${one.hashed}`),
      ...['manifest.webmanifest', 'favicon.ico', ...Object.keys(built.PAGE_ASSETS).filter((name) => name.startsWith('icons/'))].map((name) => `/page/${name}`),
    ];

    for (const path of kept) expect(worker, path).toContain(JSON.stringify(path));
    // The console's script and styles load only when a console first shows, and the work item icons only when the icon picker first opens, so the worker keeps none of them.
    for (const name of LAZY) expect(worker, name).not.toContain(asset(name).hashed);
  });
});
