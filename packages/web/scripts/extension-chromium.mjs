import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import { delimiter, dirname, join, relative } from 'node:path';
import { chromium } from 'playwright-core';

function version(file) {
  if (process.platform === 'win32') {
    // chrome.exe --version can open the user's browser on Windows. Read the executable's metadata instead.
    return spawnSync('pwsh', ['-NoProfile', '-Command',
      '$v=(Get-Item -LiteralPath $env:SB_BROWSER_FILE).VersionInfo; "$($v.ProductName) $($v.ProductVersion)"'],
    { env: { ...process.env, SB_BROWSER_FILE: file }, encoding: 'utf8' }).stdout?.trim();
  }
  return spawnSync(file, ['--version'], { encoding: 'utf8' }).stdout?.trim();
}

export function extensionChromium() {
  const pinned = chromium.executablePath();
  let revision = dirname(pinned);
  while (!/[/\\]chromium-\d+$/.test(revision) && dirname(revision) !== revision) revision = dirname(revision);
  const cache = dirname(revision);
  const candidates = [process.env.SWITCHBOARD_CHROME, pinned];
  if (dirname(revision) !== revision && existsSync(cache)) {
    for (const dir of readdirSync(cache).filter((name) => /^chromium-\d+$/.test(name)).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))) {
      candidates.push(join(cache, dir, relative(revision, pinned)));
    }
  }
  for (const dir of (process.env.PATH ?? '').split(delimiter).filter(Boolean)) {
    for (const name of ['chrome-for-testing', 'chromium', 'chromium-browser']) {
      candidates.push(join(dir, process.platform === 'win32' ? name + '.exe' : name));
    }
  }
  const found = [];
  for (const file of new Set(candidates)) {
    if (!file || !existsSync(file)) continue;
    const product = version(file);
    const major = /^(?:Google Chrome for Testing|Chrome for Testing|Chromium) (\d+)\./i.exec(product ?? '');
    if (major && Number(major[1]) >= 145) return file;
    found.push(file + ' (' + (product || 'unknown version') + ')');
  }
  throw new Error('The extension check needs Chrome for Testing or Chromium 145+. Branded Chrome ignores --load-extension. Set SWITCHBOARD_CHROME or run npx playwright-core install --no-shell chromium.' +
    (found.length ? '\nRejected: ' + found.join(', ') : ''));
}
