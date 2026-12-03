import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';

/**
 * Copy the server bundle to the Switchboard folder, so the running server does not depend on the extension's install
 * directory. True when the file changed.
 */
export function installBundle(source: string, target: string): boolean {
  const carried = readFileSync(source);

  let onDisk: Buffer | null = null;

  try {
    onDisk = readFileSync(target);
  } catch {
    // Not installed yet.
  }

  if (onDisk?.equals(carried)) {
    return false;
  }

  mkdirSync(dirname(target), { recursive: true });

  const temporary = `${target}.${process.pid}.tmp`;

  writeFileSync(temporary, carried);
  renameSync(temporary, target);

  return true;
}

/**
 * The home folder a session command (`report`, `register`, `attach`, `holder`) runs for: `<home folder>/.switchboard/server.js` names `<home folder>`. A bundle
 * anywhere else, such as the extension's own `dist/server.js`, names no home folder, so `fallback`, the home folder, is used.
 */
export function bundleHome(bundle: string | undefined, fallback: string): string {
  const dir = bundle === undefined ? null : dirname(resolve(bundle));

  return dir !== null && basename(dir) === '.switchboard' ? dirname(dir) : fallback;
}

/** The server's build identity: a hash of its bundle, so a rebuilt server differs even when the version does not. */
export function buildOf(bundle: string): string {
  return createHash('sha256').update(readFileSync(bundle)).digest('hex').slice(0, 16);
}
