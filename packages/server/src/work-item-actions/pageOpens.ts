import type { ListRow } from '../read-model/listView.js';


/** What a row opens from the page: Open in VS Code, run with `row-command`, and Open report, which the page opens in a file tab at `file`. */
export interface PageOpen {
  label: string;
  icon: string;
  /** Open report's draft, which the page reads through `local-file`. */
  file?: string;
}

/** The label of the page's control that opens the row's VS Code window. */
export const OPEN_IN_VSCODE = 'Open in VS Code';

/** The label of the control that opens an awaiting-approval row's draft, which the page opens in a file tab. */
export const OPEN_REPORT = 'Open report';

/**
 * The draft the list row's Open report names, which the page opens in a file tab and `local-file` reads for the page's selected work item; null
 * without one. The page shows History itself, and leaves out Open changes and Open in terminal, which its Changes and Console tabs replace.
 */
export function pageReportOf(row: Pick<ListRow, 'commands'>): string | null {
  const url = row.commands.find((command) => command.command['type'] === 'openUrl' && command.label === OPEN_REPORT)?.command['url'];

  return typeof url === 'string' && url !== '' ? url : null;
}

/** The window the page's VS Code controls open: the work item's workspace file; null for none. */
function destinationOf(row: Pick<ListRow, 'window'>): string | null {
  return row.window?.file ?? null;
}

/** What the row opens from the page: Open in VS Code when it has a window, then Open report when the row lists a draft, with or without a window. */
export function pageOpens(row: Pick<ListRow, 'window' | 'commands'>): PageOpen[] {
  const report = pageReportOf(row);

  return [...(destinationOf(row) === null ? [] : [{ label: OPEN_IN_VSCODE, icon: 'vscode' }]), ...(report === null ? [] : [{ label: OPEN_REPORT, icon: 'symbol-file', file: report }])];
}

/**
 * What `row-command` runs, by its label: Open in VS Code's workspace file or folder, which VS Code opens without the Switchboard extension; why
 * not when the row no longer offers it. Open report opens on the page, not through this.
 */
export function pageCommandOf(row: Pick<ListRow, 'window' | 'commands'>, label: string): { destination: string } | { refused: string } {
  const destination = destinationOf(row);

  if (destination === null || label !== OPEN_IN_VSCODE) {
    return { refused: label === OPEN_REPORT && pageReportOf(row) !== null ? 'Open report shows in a tab here.' : 'This work item can no longer do that.' };
  }

  return { destination };
}

/** A link as the server opens it for the page: an http or https URL, normalised by the URL parser; null for any other URL. */
export function tabUrl(url: string): string | null {
  let parsed: URL;

  try {
    parsed = new URL(url);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  return parsed.href;
}

/** The URL `row-open` opens for a row: `url` normalised, only when it is the row's ticket URL or one of its links now and http or https; else null. */
export function rowOpenUrl(row: { url: string; links: ReadonlyArray<{ url: string }> }, url: string): string | null {
  return url !== '' && (row.url === url || row.links.some((link) => link.url === url)) ? tabUrl(url) : null;
}
