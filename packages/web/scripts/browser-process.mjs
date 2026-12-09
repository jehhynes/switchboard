// Starts and ends the extension check's browser (extension-browser.mjs), and holds the form of the page's warnings of an undeclared answer
// that the web tests' setup fails on.
import { spawn as nodeSpawn, spawnSync } from 'node:child_process';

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

/**
 * Runs `start`, a browser's start that ends what it started before it throws, and once more after it fails, logging why: a CI runner's browser
 * at times opens no page or answers no DevTools connection on its first start, and starts on the next (CI runs 47659207546, 47663021367). A
 * start that failed because `signal` aborted is not tried again.
 */
export async function startTwice(command, start, { log = console.warn, signal } = {}) {
  try {
    return await start();
  } catch (error) {
    if (signal?.aborted) throw error;
    log(`${command} did not start (${error?.message ?? error}); starting it once more.`);
    return start();
  }
}

/** The page's warning that an answer or event does not parse by its declaration (src/connection/call.ts, src/main.ts). */
export const UNDECLARED = /^Volant Code: (.+ answered in another form|the server sent an event in another form): /;

