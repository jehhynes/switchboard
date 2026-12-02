// The package's entry for tests (the `source` condition, docs/testing.md): the page's files as build.mjs makes them, but with each script a
// stub for its bundle that names its entry and the globals the bundle is given, so tests run with no build. The integration tests and
// the browser checks test the built scripts.
import { pageAssets } from './assets.mjs';

const stubBundle = async (entry, define = {}) => `/* ${entry}, bundled by npm run build */\n${Object.entries(define).map(([name, value]) => `${name} = ${value};\n`).join('')}`;

export const { PAGE_ASSETS, PAGE_SCRIPT_HASHES } = await pageAssets(stubBundle, 'source');
