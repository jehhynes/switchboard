import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { serverRunning, stoppedFolders } from '@switchboard/core/folders/hookFolders';
import { CONTRACT_HOOK_SOURCE, HOOK_SOURCE, planHooks } from './hooks.js';
import type { Marker } from './hooks.js';

/** Claude's settings file: under CLAUDE_CONFIG_DIR when the operator set it, else `~/.claude`. */
export function claudeSettingsPath(home: string, env: NodeJS.ProcessEnv): string {
  return join(env['CLAUDE_CONFIG_DIR'] || join(home, '.claude'), 'settings.json');
}

function readText(path: string): string | null {
  try {
    return readFileSync(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return null;
    }

    throw error;
  }
}

/** Windows refuses a rename over a file another process has open, as Claude sessions often have settings.json (mechanics M8). */
const RENAME_ATTEMPTS = 10;
const RENAME_WAIT_MS = 100;

function writeAtomically(path: string, text: string): void {
  const tmp = `${path}.${process.pid}.tmp`;

  writeFileSync(tmp, text);

  for (let attempt = 1; ; attempt++) {
    try {
      renameSync(tmp, path);
      return;
    } catch (error) {
      if (attempt === RENAME_ATTEMPTS || (error as NodeJS.ErrnoException).code !== 'EPERM') {
        rmSync(tmp, { force: true });
        throw error;
      }

      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, RENAME_WAIT_MS);
    }
  }
}

/**
 * Writes `<Switchboard folder>/hook.mjs` and `contract.mjs`, adds their entries to Claude's settings, and removes the entries of other
 * Switchboard folders whose server does not run (`running`). Returns why settings were left alone, or null.
 */
export async function installHooks(
  switchboardFolder: string,
  settingsPath: string,
  nodePath: string,
  running: (switchboardFolder: string) => Promise<boolean> = serverRunning,
): Promise<string | null> {
  const hookPath = join(switchboardFolder, 'hook.mjs').replaceAll('\\', '/');
  const contractPath = join(switchboardFolder, 'contract.mjs').replaceAll('\\', '/');

  mkdirSync(switchboardFolder, { recursive: true });

  for (const [path, source] of [
    [hookPath, HOOK_SOURCE],
    [contractPath, CONTRACT_HOOK_SOURCE],
  ] as const) {
    if (readText(path) !== source) {
      writeAtomically(path, source);
    }
  }

  const text = readText(settingsPath);
  const stopped = await stoppedFolders((stale) => planHooks(text, hookPath, contractPath, nodePath, stale), running);
  const plan = planHooks(text, hookPath, contractPath, nodePath, (other) => stopped.has(other));

  if ('error' in plan) {
    return plan.error;
  }

  if ('text' in plan) {
    mkdirSync(join(settingsPath, '..'), { recursive: true });
    writeAtomically(settingsPath, plan.text);
  }

  return null;
}

/**
 * A marker file as last read: its stat, when it was read, and its marker. The file ID is read as a bigint, since a Windows file ID can pass 2^53
 * and lose its last digits as a number.
 */
interface ReadFile {
  mtimeMs: number;
  size: bigint;
  ino: bigint;
  readAt: number;
  marker: Marker;
}

/**
 * A file written this close to its read is read again, because a rewrite in the same file-system tick can keep its mtime and size (Linux
 * stamps files from a coarse clock).
 */
const RECENT_WRITE_MS = 2_000;

/** Each activity folder's files as last read, by file name. */
const folders = new Map<string, Map<string, ReadFile>>();
/** The markers read during the current `markerPass`, by folder. */
let pass: Map<string, Map<string, Marker>> | null = null;

function readFolder(dir: string): Map<string, Marker> {
  const markers = new Map<string, Marker>();
  let files: string[];

  try {
    files = readdirSync(dir).filter((file) => file.endsWith('.json'));
  } catch {
    folders.delete(dir);
    return markers;
  }

  const before = folders.get(dir);
  const after = new Map<string, ReadFile>();

  for (const file of files) {
    const path = join(dir, file);
    let entry = before?.get(file);

    try {
      const stat = statSync(path, { bigint: true, throwIfNoEntry: false });

      if (stat === undefined) {
        continue;
      }

      const mtimeMs = Number(stat.mtimeNs / 1_000_000n);

      // The hook writes a temporary file and renames it over the marker, which gives the marker a new file ID even when its size and mtime
      // are the old ones (mechanics M165); an in-place rewrite with the same size and mtime, which the hook never makes, would not be read.
      if (entry === undefined || entry.mtimeMs !== mtimeMs || entry.size !== stat.size || entry.ino !== stat.ino || entry.readAt - entry.mtimeMs < RECENT_WRITE_MS) {
        const readAt = Date.now();
        // A failed read or parse is not kept, so the next read tries the file again.
        const marker = JSON.parse(readFileSync(path, 'utf8')) as Marker | null;

        if (marker === null || typeof marker.sessionId !== 'string' || (marker.cwd !== null && typeof marker.cwd !== 'string') ||
            (marker.promptTool !== null && typeof marker.promptTool !== 'string') || !Array.isArray(marker.backgroundTypes)) {
          continue;
        }

        entry = { mtimeMs, size: stat.size, ino: stat.ino, readAt, marker };
      }

      markers.set(entry.marker.sessionId, entry.marker);
      after.set(file, entry);
    } catch {
      continue;
    }
  }

  folders.set(dir, after);

  return markers;
}

/**
 * Hook markers by native session ID. An unreadable marker is skipped; the next hook event rewrites it. Only files whose stat changed are read
 * again, and inside a {@link markerPass} the folder is read once.
 */
export function readMarkers(switchboardFolder: string): Map<string, Marker> {
  const dir = join(switchboardFolder, 'activity');
  let markers = pass?.get(dir);

  if (markers === undefined) {
    markers = readFolder(dir);
    pass?.set(dir, markers);
  }

  return new Map(markers);
}

/** How long a marker of no stored session is kept after its last write. */
export const MARKER_KEEP_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * Deletes each marker in `<Switchboard folder>/activity` last written more than `MARKER_KEEP_MS` before `now` whose session ID, by file name or content,
 * `known` does not hold. Every Claude session on the computer writes a marker, and only its `SessionEnd` deletes it, so a session that is killed
 * or crashes leaves its marker for good. Returns how many it deleted and how many it could not.
 */
export function pruneMarkers(switchboardFolder: string, known: (sessionId: string) => boolean, now: number): { removed: number; failed: number } {
  const dir = join(switchboardFolder, 'activity');
  const result = { removed: 0, failed: 0 };
  let files: string[];

  try {
    files = readdirSync(dir).filter((file) => file.endsWith('.json'));
  } catch {
    return result;
  }

  for (const file of files) {
    const path = join(dir, file);

    try {
      const stat = statSync(path, { throwIfNoEntry: false });

      if (stat === undefined || now - stat.mtimeMs <= MARKER_KEEP_MS || known(file.slice(0, -'.json'.length))) {
        continue;
      }

      let sessionId: unknown = null;

      try {
        sessionId = (JSON.parse(readFileSync(path, 'utf8')) as Partial<Marker>).sessionId;
      } catch {
        // An unreadable marker names no session but its file's.
      }

      // A hook that wrote the marker again since the stat, as for a session resumed after a week, keeps it.
      if ((typeof sessionId === 'string' && known(sessionId)) || statSync(path, { throwIfNoEntry: false })?.mtimeMs !== stat.mtimeMs) {
        continue;
      }

      rmSync(path);
      result.removed++;
    } catch {
      result.failed++;
    }
  }

  return result;
}

/** Runs `read` with every `readMarkers` inside it answered from one read of each folder, as a marker tick's callers share one. */
export function markerPass<T>(read: () => T): T {
  if (pass !== null) {
    return read();
  }

  pass = new Map();

  try {
    return read();
  } finally {
    pass = null;
  }
}
