import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, join } from 'node:path';
import { build } from 'esbuild';
import { ICON_FONT, ICON_LICENSE, ICONS_DIR } from '@switchboard/core/list/icons';

import { chromeManifestText } from './src/manifest.mjs';

// dist/ is the unpacked extension that Chrome loads.
mkdirSync('dist', { recursive: true });
writeFileSync('dist/manifest.json', chromeManifestText());

for (const file of ['github/content.css', 'embedding/iframeHost.html']) {
  copyFileSync(`src/${file}`, `dist/${basename(file)}`);
}

copyFileSync(createRequire(import.meta.url).resolve('@vscode/codicons/dist/codicon.ttf'), 'dist/codicon.ttf');
// Switchboard's extra icons, a second face of the codicon family in content.css, with their licence.
copyFileSync(join(ICONS_DIR, ICON_FONT), `dist/${ICON_FONT}`);
copyFileSync(join(ICONS_DIR, ICON_LICENSE), 'dist/switchboard-icons-LICENSE.txt');

copyFileSync('assets/switchboard.ico', 'dist/switchboard.ico');

for (const size of [16, 32, 48, 128, 256]) {
  copyFileSync(`assets/icon-${size}.png`, `dist/icon-${size}.png`);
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
