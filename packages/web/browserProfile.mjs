// Ends a check's headless browser and removes its temp folder (check-console.mjs, check-fade.mjs, check-offline.mjs, check-shell.mjs).
import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';

/**
 * Kills the browser and waits for it to exit. On Windows, killing the browser alone leaves its child processes holding the profile's files,
 * so taskkill first ends the browser's whole process tree.
 */
export async function stopBrowser(browser, exited, { platform = process.platform, run = spawnSync } = {}) {
  if (platform === 'win32' && browser.exitCode === null && browser.signalCode === null && browser.pid !== undefined) {
    run('taskkill', ['/pid', String(browser.pid), '/t', '/f'], { stdio: 'ignore' });
  }
  browser.kill();
  await exited;
}

/** Removes a check's temp folder, trying 20 more times 250 ms apart. A folder the system still holds is left with a warning: it is not a check result. */
export function removeTemp(dir, { rm = rmSync, warn = console.warn } = {}) {
  try {
    rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
  } catch (error) {
    warn(`warning: could not remove ${dir} (${error?.code ?? error}); delete it by hand.`);
  }
}
