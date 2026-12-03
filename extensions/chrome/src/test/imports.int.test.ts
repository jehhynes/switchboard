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
