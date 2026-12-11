// The web page's files, which build.mjs writes to dist/index.js and source.mjs gives tests without a build.
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { extraIconCss, ICON_FONT, ICONS_DIR } from '@volant/core/list/icons';

const require = createRequire(import.meta.url);
const DIR = dirname(fileURLToPath(import.meta.url));
/** Reads a file by its path from this package's folder, whatever the working folder. */
const read = (file, encoding) => readFileSync(resolve(DIR, file), encoding);
/** The Volant Code icon set, kept whole (assets/brand/README.md). */
const BRAND = '../../assets/brand';

/**
 * The work item icons as the page and the server read them (`WorkIconFile` in @volant/shared/list/workLook): Lucide's icons, each as its SVG's
 * shapes and its search words, and its licence.
 */
function workIconFile() {
  const nodes = JSON.parse(readFileSync(require.resolve('lucide-static/icon-nodes.json'), 'utf8'));
  const tags = JSON.parse(readFileSync(require.resolve('lucide-static/tags.json'), 'utf8'));
  const icons = Object.fromEntries(Object.keys(nodes).sort().map((name) => [name, [nodes[name].map(([tag, attributes]) => [tag, Object.fromEntries(Object.entries(attributes).map(([key, value]) => [key, String(value)]))]), (tags[name] ?? []).join(',')]]));

  return JSON.stringify({ license: readFileSync(require.resolve('lucide-static/LICENSE'), 'utf8'), icons });
}

/**
 * The page's files by their name under /page/, and the CSP sources of its inline scripts. `bundle(entry, define)` answers the script an
 * entry in src bundles to, with `define`'s globals replaced; `diffBuild` names the diff viewer build the page loads.
 */
export async function pageAssets(bundle, diffBuild) {
  const codicons = dirname(require.resolve('@vscode/codicons/dist/codicon.css'));
  const theme = read('src/theme.css', 'utf8');
  // The installed page's window and splash take the colour of the page's bars and header, the side bar's: 2026 Dark's, the default, and in
  // the pages' theme-color also 2026 Light's while the operating system is set to light. A manifest has no light variant.
  const [, themeColorLight, themeColor] = /--vc-chrome:\s*light-dark\((#[0-9a-fA-F]{6}),\s*(#[0-9a-fA-F]{6})\)/.exec(theme);
  const html = (file) => read(file, 'utf8').replaceAll('{{themeColorLight}}', themeColorLight).replaceAll('{{themeColor}}', themeColor);
  const text = (mime, body) => ({ mime, body, base64: false });
  const binary = (mime, file) => ({ mime, body: read(file).toString('base64'), base64: true });
  const manifest = {
    id: '/page/',
    name: 'Volant Code',
    short_name: 'Volant Code',
    description: "Volant Code's work items and conversations.",
    start_url: '/page/',
    scope: '/page/',
    display: 'standalone',
    background_color: themeColor,
    theme_color: themeColor,
    // The icon set's own manifest icons, with its sizes and purposes: the pointed tile, drawn for each size, as `any` for Windows, macOS,
    // Linux and ChromeOS, and the full-bleed tile as `maskable` for Android (assets/brand/README.md). Each is served under /page/icons/.
    icons: JSON.parse(read(`${BRAND}/pwa/manifest.webmanifest`, 'utf8')).icons.map((icon) => ({ ...icon, src: icon.src.replace(/^\//, '') })),
  };
  const hashOf = (body) => createHash('sha256').update(body).digest('hex').slice(0, 16);
  /** A shell file's name with its content's hash, as `page-<hash>.js`: the server serves it gzipped for good under that name. */
  const hashedName = (name, body) => name.replace(/(\.[a-z]+)$/, `-${hashOf(body)}$1`);
  const ttf = read(join(codicons, 'codicon.ttf'));
  // Volant Code's extra icons: their font is a second face of the codicon family, added to codicon.css.
  const extraTtf = read(join(ICONS_DIR, ICON_FONT));
  const shell = { 'codicon.ttf': hashedName('codicon.ttf', ttf), [ICON_FONT]: hashedName(ICON_FONT, extraTtf) };
  const codiconCss = read(join(codicons, 'codicon.css'), 'utf8').replace(/url\("\.\/codicon\.ttf(\?[^"]*)?"\)/, `url("./${shell['codicon.ttf']}")`) + extraIconCss(`./${shell[ICON_FONT]}`);
  // The console's script and xterm.js's styles, loaded only when a console first shows, by the hashed names of this build, so a page open
  // across a server update fails to load them rather than load another build's.
  const consoleJs = await bundle('src/console/consoleEntry.ts');
  const consoleName = hashedName('console.js', consoleJs);
  const xtermCss = read(require.resolve('@xterm/xterm/css/xterm.css'), 'utf8');
  const xtermName = hashedName('xterm.css', xtermCss);
  // The work item icons, loaded only when the icon picker opens, by the hashed name of this build.
  const workIcons = workIconFile();
  const workIconsName = hashedName('work-icons.json', workIcons);
  // The page imports the diff viewer, the console and the work item icons from the build it was built with (`__DIFF_BUILD__`, `__CONSOLE_JS__`,
  // `__XTERM_CSS__`, `__WORK_ICONS__`).
  const pageJs = await bundle('src/entry.ts', { __DIFF_BUILD__: JSON.stringify(diffBuild), __CONSOLE_JS__: JSON.stringify(consoleName), __XTERM_CSS__: JSON.stringify(xtermName), __WORK_ICONS__: JSON.stringify(workIconsName) });
  const pageCss = ['src/tokens.css', 'src/shell/shell.css', 'src/conversation/bubbles.css', 'src/conversation/composer.css', 'src/conversation/picker.css', 'src/shell/menu.css', 'src/conversation/questionCard.css', 'src/shell/emptyState.css', 'src/list/list.css', 'src/list/newSession.css', 'src/dialogs/dialogs.css', 'src/conversation/header.css', 'src/tabs/tabs.css', 'src/conversation/timeline.css', 'src/markdown/markdown.css', 'src/conversation/lightbox.css', 'src/files/files.css', 'src/log/log.css', 'src/console/heldSessions.css', 'src/console/console.css', 'src/history/history.css', 'src/shell/toast.css', 'src/pwa/installInvite.css', 'src/connection/connection.css', 'src/shell/opening.css', 'src/tabs/browser.css', 'src/settings/settings.css', 'src/changes/changes.css'].map((name) => read(name, 'utf8')).join('');

  shell['codicon.css'] = hashedName('codicon.css', codiconCss);
  shell['theme.css'] = hashedName('theme.css', theme);
  shell['page.css'] = hashedName('page.css', pageCss);
  shell['page.js'] = hashedName('page.js', pageJs);

  // The boot script, inline in index.html so it runs before any file loads, which the page's CSP allows by its hash: it shows Can't reach
  // Volant Code when page.js or a stylesheet fails to load, or the page has not started within 8 s.
  const boot = read('src/pwa/boot.js', 'utf8').trim();
  const indexHtml = Object.entries(shell).reduce((page, [name, hashed]) => page.replaceAll(`{{${name}}}`, hashed), html('src/pwa/index.html').replace('{{boot}}', () => boot));
  // What the service worker keeps for each build (src/pwa/sw.ts): the page and its shell's files, the icons and the manifest.
  // Every PNG of the set's installed-app folder, the manifest's icons and the Apple touch icons, and its favicon with 16, 32 and 48 px.
  const icons = {
    'favicon.ico': binary('image/x-icon', `${BRAND}/pwa/favicon.ico`),
    ...Object.fromEntries(readdirSync(resolve(DIR, BRAND, 'pwa/icons')).sort().map((file) => [`icons/${file}`, binary('image/png', `${BRAND}/pwa/icons/${file}`)])),
  };
  const precache = ['/page/', ...[...Object.values(shell), 'manifest.webmanifest', ...Object.keys(icons)].map((name) => `/page/${name}`)];
  const shellVersion = hashOf(indexHtml + JSON.stringify(shell) + JSON.stringify(icons));
  /** A shell file under its plain name, and the hashed name the page loads it by. */
  const shellText = (name, mime, body) => ({ ...text(mime, body), hashed: shell[name] });
  const assets = {
    'index.html': text('text/html; charset=utf-8', indexHtml),
    'page.js': shellText('page.js', 'text/javascript; charset=utf-8', pageJs),
    // The console's script and xterm.js's styles, loaded only when a console first shows.
    'console.js': { ...text('text/javascript; charset=utf-8', consoleJs), hashed: consoleName },
    'xterm.css': { ...text('text/css; charset=utf-8', xtermCss), hashed: xtermName },
    // Lucide's icons for work items (`WorkIconFile`), with its licence; the server reads it too, to check an icon's name and draw it in rows.
    'work-icons.json': { ...text('application/json', workIcons), hashed: workIconsName },
    'page.css': shellText('page.css', 'text/css; charset=utf-8', pageCss),
    'theme.css': shellText('theme.css', 'text/css; charset=utf-8', theme),
    'codicon.css': shellText('codicon.css', 'text/css; charset=utf-8', codiconCss),
    'codicon.ttf': { ...binary('font/ttf', join(codicons, 'codicon.ttf')), hashed: shell['codicon.ttf'] },
    [ICON_FONT]: { ...binary('font/ttf', join(ICONS_DIR, ICON_FONT)), hashed: shell[ICON_FONT] },
    // VS Code's Seti file icons (src/seti/LICENSE.txt), which the page loads the first time it draws a file's icon (src/files/fileIcons.tsx).
    'file-icons.json': text('application/json', JSON.stringify({ ...JSON.parse(read('src/seti/file-icons.json', 'utf8')), license: read('src/seti/LICENSE.txt', 'utf8') })),
    'seti.woff': binary('font/woff', 'src/seti/seti.woff'),
    'manifest.webmanifest': text('application/manifest+json', JSON.stringify(manifest)),
    'sw.js': text('text/javascript; charset=utf-8', await bundle('src/pwa/swEntry.ts', { __SHELL__: JSON.stringify(precache), __SHELL_VERSION__: JSON.stringify(shellVersion) })),
    ...icons,
  };

  return { PAGE_ASSETS: assets, PAGE_SCRIPT_HASHES: [`'sha256-${createHash('sha256').update(boot).digest('base64')}'`] };
}
