import { shownTitle } from '@volant/domain/model';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { adhocIdentity } from '@volant/domain/sources/builtInSources';
import { volantFolderOf } from '@volant/core/folders/paths';
import { ticketKey } from '../read-model/rows.js';
import type { KeyLabels } from '../read-model/rows.js';
import type { WorkItemView } from '../read-model/snapshot.js';

/**
 * A work item's VS Code window. `name` names the workspace file and ends the window title, as `vc:<name>`, which tells the
 * window apart; `title` is the ticket title, which starts it. The first folder never changes for a name.
 */
export interface CodeWindow {
  name: string;
  title: string;
  folders: string[];
  /** The window's `.code-workspace` file, `<Volant Code folder>/windows/<name>.code-workspace`; null for a folder window, which has none. */
  file: string | null;
}

/** Where the item windows' workspace files are, `<Volant Code folder>/windows`. */
export function windowsDir(home: string): string {
  return join(volantFolderOf(home), 'windows');
}

/**
 * The workspace file's text: the folders, a `window.title` of the ticket title, the active editor and `vc:<name>`, and
 * `extensions.ignoreRecommendations`, because VS Code keeps a dismissed recommendation prompt per workspace, so each new item window would
 * ask again. VS Code reads every `$` in a title as the start of a variable and drops the text up to a later `}`, so the ticket title's
 * `$` becomes a fullwidth `＄`.
 */
export function workspaceText(window: CodeWindow): string {
  const title = `${window.title.replaceAll('$', '＄')}\${separator}\${activeEditorShort}\${separator}vc:${window.name}`;

  return `${JSON.stringify({ folders: window.folders.map((path) => ({ path })), settings: { 'window.title': title, 'window.titleSeparator': ' · ', 'extensions.ignoreRecommendations': true } }, null, 2)}\n`;
}

/** Writes a window's workspace file when its text differs, because VS Code applies any change to an open window; `written` caches what each file holds. */
export function writeWorkspaceFile(window: CodeWindow, written: Map<string, string> = new Map()): void {
  const text = workspaceText(window);
  const file = window.file;

  // A folder window has no workspace file to write.
  if (file === null || written.get(file) === text) {
    return;
  }

  let current: string | null = null;

  try {
    current = readFileSync(file, 'utf8');
  } catch {
    // A missing file is written.
  }

  if (current !== text) {
    const temporary = `${file}.${process.pid}.tmp`;

    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(temporary, text);
    renameSync(temporary, file);
  }

  written.set(file, text);
}

/**
 * The work item's window: the latest session's folder first, else the worktree, with the worktree second when the session ran
 * elsewhere; null with neither. The name is the ticket key, the first folder's name when that folder is not the worktree, and a hash of the first folder.
 */
export function windowOf(item: WorkItemView, windows: string, labels: KeyLabels): CodeWindow | null {
  const folders = windowFolders(item);

  if (folders === null) {
    return null;
  }

  const first = folders[0]!;
  const worktree = item.worktree?.path ?? null;
  const inWorktree = worktree !== null && samePath(first, worktree);
  // The hash names the first folder, so a window's first folder never changes: another folder, or a moved worktree, gets another window.
  const hash = createHash('sha256').update(normalPath(first)).digest('hex').slice(0, 6);
  // A ticket an earlier server moved to a source keeps its ad-hoc name, so its open window is still found.
  const named = ticketKey(item.ticket.adhocKey === null ? item.ticket : adhocIdentity(item.ticket.adhocKey), labels);
  const key = `${named.replace(' ', '-')}${inWorktree ? '' : `-${folderName(first)}`}-${hash}`;
  const name = key.replace(/[^A-Za-z0-9._-]+/g, '-');

  return { name, title: shownTitle(item, item.ticket), folders, file: join(windows, `${name}.code-workspace`) };
}

/** The work item's window's folders (`windowOf`): the latest session's folder first, else the worktree, with the worktree second when the session ran elsewhere; null with neither. */
export function windowFolders(item: WorkItemView): string[] | null {
  const first = item.sessions.at(-1)?.cwd ?? item.worktree?.path ?? null;

  if (first === null || first === '') {
    return null;
  }

  const worktree = item.worktree?.path ?? null;

  return worktree === null || samePath(first, worktree) ? [first] : [first, worktree];
}

function normalPath(path: string): string {
  return path.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
}

function samePath(a: string, b: string): boolean {
  return normalPath(a) === normalPath(b);
}

function folderName(path: string): string {
  return path.split(/[\\/]/).filter((segment) => segment !== '').at(-1) ?? path;
}
