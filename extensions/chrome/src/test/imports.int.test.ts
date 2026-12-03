// @vitest-environment node
import { fileURLToPath } from 'node:url';
import { buildSync } from 'esbuild';
import { expect, it } from 'vitest';

it.each(['background.ts', 'embedding/iframeHost.ts'])('keeps the generic %s import graph free of GitHub modules', (entry) => {
  const result = buildSync({
    entryPoints: [fileURLToPath(new URL(`../${entry}`, import.meta.url))],
    bundle: true,
    platform: 'browser',
    write: false,
    metafile: true,
  });
  const inputs = Object.keys(result.metafile.inputs);

  expect(inputs.length).toBeGreaterThan(1);
  expect(inputs.filter((path) => /github/i.test(path))).toEqual([]);
});

it.each(['chrome', 'firefox'])('bundles only the features imported by the %s entry, without browser feature flags', (browser) => {
  const result = buildSync({
    entryPoints: [fileURLToPath(new URL(`../../../${browser}/src/entry.ts`, import.meta.url))],
    bundle: true,
    platform: 'browser',
    write: false,
    metafile: true,
  });
  const inputs = Object.keys(result.metafile.inputs).map((path) => path.replaceAll('\\', '/'));

  expect(inputs.some((path) => path.endsWith('/bridge/server.ts'))).toBe(true);
  expect(inputs.some((path) => path.endsWith('/github/background.ts'))).toBe(true);
  for (const feature of ['embedding', 'tab-group']) {
    expect(inputs.some((path) => path.includes(`/${feature}/`))).toBe(browser === 'chrome');
  }
});
