import { isAbsolute, join, resolve } from 'node:path';

/** The Switchboard folder holds state, the server bundle and its log, and settings and playbooks unless a config folder is set. */
export function switchboardFolderOf(home: string): string {
  return join(home, '.switchboard');
}

export function serverRecordPath(home: string): string {
  return join(switchboardFolderOf(home), 'server.json');
}

export function serverLogPath(home: string): string {
  return join(switchboardFolderOf(home), 'server.log');
}

export function serverBundlePath(home: string): string {
  return join(switchboardFolderOf(home), 'server.js');
}


/**
 * The folder holding settings.json from a typed path, such as the `switchboard.configDir` setting, with a leading `~` meaning
 * `osHome`, or the Switchboard folder when the path is empty. A relative path is an error, which names the path as `name`.
 */
export function resolveConfigDir(setting: string, home: string, osHome: string, name = 'switchboard.configDir'): { dir: string } | { error: string } {
  const value = setting.trim();

  if (value === '') {
    return { dir: resolve(switchboardFolderOf(home)) };
  }

  const expanded = value === '~' || /^~[\\/]/.test(value) ? join(osHome, value.slice(1)) : value;

  return isAbsolute(expanded) ? { dir: resolve(expanded) } : { error: `${name} must be an absolute path or start with ~: ${value}` };
}
/** The environment variable naming a Code Mode session's artifact folder (architecture.md § Artifacts). */
export const ARTIFACTS_ENV = 'CLAUDE_ARTIFACTS_DIR';

/**
 * A work item's artifact folder, `<session folder>/.wip/artifacts/w<work item ID>` (architecture.md § Artifacts): its own, so a later work item
 * that shares the worktree never lists an earlier one's artifacts.
 */
export function artifactsDir(cwd: string, workItemId: number): string {
  return join(cwd, '.wip', 'artifacts', `w${workItemId}`);
}
