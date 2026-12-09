import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, join } from 'node:path';
import { build } from 'esbuild';
import { ICON_FONT, ICON_LICENSE, ICONS_DIR } from '@volant/core/list/icons';

import { chromeManifestText } from './src/manifest.mjs';

// dist/ is the unpacked extension that Chrome loads.
mkdirSync('dist', { recursive: true });
writeFileSync('dist/manifest.json', chromeManifestText());

for (const file of ['github/content.css', 'embedding/iframeHost.html']) {
  copyFileSync(`src/${file}`, `dist/${basename(file)}`);
}

copyFileSync(createRequire(import.meta.url).resolve('@vscode/codicons/dist/codicon.ttf'), 'dist/codicon.ttf');
// Volant Code's extra icons, a second face of the codicon family in content.css, with their licence.
copyFileSync(join(ICONS_DIR, ICON_FONT), `dist/${ICON_FONT}`);
copyFileSync(join(ICONS_DIR, ICON_LICENSE), 'dist/volant-icons-LICENSE.txt');

// The Volant Code icon set (assets/brand/README.md): its Windows icon, with 16 to 256 px, and its PNGs, pixel-fitted through 44 px.
const BRAND = '../../assets/brand';

copyFileSync(`${BRAND}/pwa/volant-code.ico`, 'dist/volant.ico');

for (const size of [16, 32, 48, 128, 256]) {
  copyFileSync(`${BRAND}/png/icon-${size}.png`, `dist/icon-${size}.png`);
}

await build({
  entryPoints: { content: 'src/github/main.ts', layoutStart: 'src/github/layoutStart.ts', background: 'src/entry.ts', iframeHost: 'src/embedding/iframeHost.ts' },
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'chrome120',
  outdir: 'dist',
  logLevel: 'info',
});
