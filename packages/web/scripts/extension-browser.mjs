import { mkdtempSync, readFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { launchBrowser, startTwice, stopBrowser } from './browser-process.mjs';
import { checkWait } from './check-wait.mjs';

export async function waitForExtension(label, ready) {
  const deadline = Date.now() + 8_000;
  while (!await ready()) {
    if (Date.now() >= deadline) throw new Error(label + ' did not finish in 8 s');
    await delay(50);
  }
}

// Bound retries for the whole profile. Recursive rm's per-directory retries can multiply on one locked file.
async function removeProfile(profile) {
  const deadline = Date.now() + 8_000;
  for (;;) {
    try {
      await rm(profile, { recursive: true, force: true });
      return;
    } catch (error) {
      if (!['EBUSY', 'ENOTEMPTY', 'EPERM'].includes(error.code) || Date.now() >= deadline) throw error;
      await delay(100);
    }
  }
}

// Requests, including the extension's fixed loopback port, terminate here. The proxy never connects upstream. `connect` opens the check's
// connection to the browser at its port; a start whose port or connection fails is ended and tried once more (`startTwice`).
export async function withExtensionBrowser({ command, args, respond, portFile, readPort, connect, log }, check) {
  const proxy = createServer(respond);
  proxy.on('connect', (_request, socket) => socket.destroy());
  let launch;
  let profile;
  let close;
  const interrupted = new AbortController();
  const interrupt = (signal) => interrupted.abort(new Error('Extension check interrupted by ' + signal));
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  // Ends the browser, by the protocol's close once the check gave one, and removes its profile.
  const end = async () => {
    if (launch && !launch.ended) {
      // The protocol acknowledges close before the browser finishes releasing its profile.
      if (close) await Promise.race([
        close().catch(() => {}).then(() => launch.exited),
        delay(5_000, undefined, { ref: false }),
      ]);
      if (!launch.ended) await checkWait(command + ' exit', async () => {
        await stopBrowser(launch.browser, launch.exited);
        await launch.exited;
      });
    }
    if (profile) await removeProfile(profile);
  };
  const stopped = new Promise((_, fail) => interrupted.signal.addEventListener('abort', () => fail(interrupted.signal.reason)));
  // Raced by each step it stops; a rejection none races yet is not an unhandled one.
  stopped.catch(() => {});
  try {
    await new Promise((done, fail) => proxy.once('error', fail).listen(0, '127.0.0.1', done));
    interrupted.signal.throwIfAborted();
    const connection = await startTwice(command, async () => {
      interrupted.signal.throwIfAborted();
      launch = undefined;
      profile = mkdtempSync(join(tmpdir(), 'switchboard-extension-'));
      try {
        launch = launchBrowser(command, args(profile, proxy.address().port));
        const port = await checkWait(command + ' startup', async (signal) => {
          while (!signal.aborted) {
            interrupted.signal.throwIfAborted();
            if (launch.ended) throw launch.ended;
            try {
              const contents = readFileSync(join(profile, portFile), 'utf8');
              if (contents.trim()) return readPort(contents);
            } catch (error) { if (error.code !== 'ENOENT') throw error; }
            await delay(50);
          }
        });
        return await checkWait('Connecting to ' + command, () => Promise.race([connect(port), stopped]));
      } catch (error) {
        await end();
        throw error;
      }
    }, { log, signal: interrupted.signal });
    interrupted.signal.throwIfAborted();
    await checkWait('Packaged extension in ' + command, () => Promise.race([
      check(connection, (shutdown) => { close = shutdown; }), stopped,
    ]));
  } finally {
    try {
      await end();
    } finally {
      proxy.closeAllConnections();
      proxy.close();
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', interrupt);
    }
  }
  interrupted.signal.throwIfAborted();
}
