// Starts and ends a check's headless browser, removes its temp folder and reads the page's warnings of an undeclared answer (check-console.mjs,
// check-reply-fade.mjs, check-connection-recovery.mjs, check-page-layout.mjs).
import { spawn as nodeSpawn, spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';

/**
 * Starts the browser. `exited` settles once it exits or closes, or fails to start, which throws or emits `error` and may emit neither; `ended`
 * is then the error that says so, which a check throws as its failure. `browser` is null when spawning it threw. An `error` from a browser
 * that started, as a failed kill, is stopBrowser's to report.
 */
export function launchBrowser(command, args, { spawn = nodeSpawn } = {}) {
  let browser;

  try {
    browser = spawn(command, args, { stdio: 'ignore' });
  } catch (error) {
    return { browser: null, ended: new Error(`${command} could not start: ${error.code ?? error.message}`), exited: Promise.resolve() };
  }

  const launch = { browser, ended: null, exited: null };

  launch.exited = new Promise((done) => {
    const end = (error) => {
      launch.ended ??= error;
      done();
    };

    browser.once('exit', (code, signal) => end(new Error(`${command} exited with ${code ?? signal}`)));
    browser.once('close', (code, signal) => end(new Error(`${command} exited with ${code ?? signal}`)));
    browser.on('error', (error) => {
      if (browser.pid === undefined) end(new Error(`${command} could not start: ${error.code ?? error.message}`));
    });
  });

  return launch;
}

/**
 * Kills the browser, if it started, and waits for it to exit. On Windows, killing the browser alone leaves its child processes holding the profile's files,
 * so taskkill first ends the browser's whole process tree. A kill that fails, which the browser reports with an `error`, is left with a warning
 * naming its process, since waiting for its exit would never end.
 */
export async function stopBrowser(browser, exited, { platform = process.platform, run = spawnSync, warn = console.warn } = {}) {
  if (browser === null) return;
  if (platform === 'win32' && browser.exitCode === null && browser.signalCode === null && browser.pid !== undefined) {
    run('taskkill', ['/pid', String(browser.pid), '/t', '/f'], { stdio: 'ignore' });
  }
  let failed = null;
  const refused = (error) => { failed = error; };

  browser.on?.('error', refused);
  browser.kill();
  browser.off?.('error', refused);
  if (failed !== null) {
    warn(`warning: could not stop the browser, process ${browser.pid} (${failed.code ?? failed.message}); end it by hand.`);
    return;
  }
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

/** The page's warning that an answer or event does not parse by its declaration (src/connection/call.ts, src/main.ts). */
export const UNDECLARED = /^Switchboard: (.+ answered in another form|the server sent an event in another form): /;

/**
 * The page's warning that a check's fake server gave an answer or event its declaration refuses, from a DevTools message once `Runtime.enable` was
 * sent; null for any other message. A check fails on it, so its fake server cannot drift from the routes.
 */
export function undeclaredAnswer(message) {
  const text = message.method === 'Runtime.consoleAPICalled' && message.params.type === 'warning' ? message.params.args?.[0]?.value : undefined;

  return typeof text === 'string' && UNDECLARED.test(text) ? text : null;
}
