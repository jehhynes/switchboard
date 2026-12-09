import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ICON_FONT, ICON_LICENSE, ICONS_DIR } from '@volant/core/list/icons';
import { buildNumber } from './src/version.mjs';
import { firefoxCss } from './src/css.mjs';

// dist/ is the unpacked extension that Firefox loads, built from the Chrome extension's source.
const chrome = '../chrome';
/** The Volant Code icon set (assets/brand/README.md). */
const brand = '../../assets/brand';

/** The folders and names of the Chrome files that are copied rather than bundled. */
export const copiedSources = { [`${chrome}/src`]: ['manifestDetails.json'], 'src': ['manifest.mjs'], [`${chrome}/src/github`]: ['content.css'], [`${brand}/pwa/icons`]: [16, 32, 48, 128].map((size) => `icon-${size}.png`) };

/** web-ext's command line script, which runs with Node itself, so no shell splits its arguments. */
export const webExt = join(dirname(fileURLToPath(import.meta.resolve('web-ext'))), 'bin/web-ext.js');

/** Writes the manifest, CSS, font and icons to dist/, with a new build number in the version. */
export async function writeCopied() {
  const { firefoxManifestText } = await import(`./src/manifest.mjs?build=${Date.now()}`);
  mkdirSync('dist', { recursive: true });
  writeFileSync('dist/manifest.json', firefoxManifestText(buildNumber(Date.now())));
  writeFileSync('dist/content.css', firefoxCss(readFileSync(`${chrome}/src/github/content.css`, 'utf8')));
  copyFileSync(createRequire(import.meta.url).resolve('@vscode/codicons/dist/codicon.ttf'), 'dist/codicon.ttf');
  copyFileSync(join(ICONS_DIR, ICON_FONT), `dist/${ICON_FONT}`);
  copyFileSync(join(ICONS_DIR, ICON_LICENSE), 'dist/volant-icons-LICENSE.txt');

  for (const size of [16, 32, 48, 128]) {
    copyFileSync(`${brand}/pwa/icons/icon-${size}.png`, `dist/icon-${size}.png`);
  }
}

/** @type {import('esbuild').BuildOptions} */
export const bundle = {
  entryPoints: { content: `${chrome}/src/github/main.ts`, layoutStart: `${chrome}/src/github/layoutStart.ts`, background: 'src/entry.ts' },
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'firefox140',
  // Firefox's `browser` namespace returns promises for every call; the source is written against `chrome`.
  define: { chrome: 'browser' },
  outdir: 'dist',
  logLevel: 'info',
};
