// Builds the web page (architecture.md § Web page) and writes dist/index.js, which carries each of its files as a string, so the server bundle
// serves the page that matches it without files of its own on disk.
import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import esbuild from 'esbuild';
import { pageAssets } from './assets.mjs';

/**
 * The diff viewer (architecture.md § Web page): ES modules with code splitting in dist/diff, so each grammar and theme is a chunk of its own
 * that loads only when a file needs it, with `shiki/langs` swapped for the grammars in src/diff/langs.ts, and manifest.json naming the build
 * by a hash of every file's name and content and listing the files, which the extension installs in `<Volant Code folder>/web/diff/<build>/` and the server
 * serves only by those names. Answers the build.
 */
async function buildDiff() {
  rmSync('dist/diff', { recursive: true, force: true });
  await esbuild.build({
    entryPoints: { diff: 'src/diff/viewer.ts', worker: 'src/diff/worker.ts' },
    bundle: true,
    format: 'esm',
    splitting: true,
    platform: 'browser',
    target: 'es2022',
    minify: true,
    outdir: 'dist/diff',
    chunkNames: 'chunks/[name]-[hash]',
    loader: { '.json': 'json' },
    logLevel: 'warning',
    plugins: [{ name: 'diff-langs', setup: (build) => build.onResolve({ filter: /^shiki\/langs$/ }, () => ({ path: join(process.cwd(), 'src', 'diff', 'langs.ts') })) }],
  });

  const files = readdirSync('dist/diff', { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name).slice('dist/diff/'.length).replaceAll('\\', '/'))
    .sort();
  const hash = createHash('sha256');

  for (const file of files) {
    hash.update(file).update('\0').update(readFileSync(join('dist/diff', file))).update('\0');
  }

  const build = hash.digest('hex').slice(0, 16);

  writeFileSync('dist/diff/manifest.json', JSON.stringify({ build, files }, null, 2));
  return build;
}

const diffBuild = await buildDiff();
const bundle = async (entry, define = {}) =>
  (
    await esbuild.build({
      entryPoints: [entry],
      bundle: true,
      format: 'iife',
      platform: 'browser',
      target: 'es2022',
      minify: true,
      write: false,
      logLevel: 'info',
      // The page's .tsx parts are Preact components (architecture.md § Web page).
      jsx: 'automatic',
      jsxImportSource: 'preact',
      define,
    })
  ).outputFiles[0].text;
const { PAGE_ASSETS, PAGE_SCRIPT_HASHES } = await pageAssets(bundle, diffBuild);

mkdirSync('dist', { recursive: true });
writeFileSync(
  'dist/index.js',
  `/** The web page's files, by their name under /page/. Written by build.mjs. */\nexport const PAGE_ASSETS = ${JSON.stringify(PAGE_ASSETS)};\n/** The CSP sources of the page's inline scripts. */\nexport const PAGE_SCRIPT_HASHES = ${JSON.stringify(PAGE_SCRIPT_HASHES)};\n`,
);
writeFileSync(
  'dist/index.d.ts',
  "/** The web page's files, by their name under /page/; a binary file's body is base64, an immutable one never changes under its name, and a shell file, the console's script or xterm.js's styles is served only under its `hashed` name, for good. */\nexport declare const PAGE_ASSETS: Record<string, { mime: string; body: string; base64: boolean; immutable?: boolean; hashed?: string }>;\n/** The CSP sources of the page's inline scripts. */\nexport declare const PAGE_SCRIPT_HASHES: string[];\n",
);
