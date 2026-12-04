import type { CodeWindow } from '../access/workspaces.js';

/** What a row opens from the page: Open in VS Code, run with `row-command`, and Open report, which the page opens in a file tab at `file`. */
export interface PageOpen {
  label: string;
  icon: string;
  /** Open report's draft, which the page reads through `local-file`. */
  file?: string;
}

/** The words of the row's open that starts VS Code on its window. */
export const OPEN_IN_VSCODE = 'Open in VS Code';

/** The words of the row's open that shows an awaiting-approval row's draft, which the page opens in a file tab. */
export const OPEN_REPORT = 'Open report';

/** The draft the row's Open report names, which the page opens in a file tab and `local-file` reads for the page's selected work item; null without one. */
export function pageReportOf(row: { opens: readonly PageOpen[] }): string | null {
  return row.opens.find((open) => open.label === OPEN_REPORT)?.file ?? null;
}

/**
 * What the row opens from the page: Open in VS Code when it has a window with a workspace file, then Open report when it has a draft, `report`,
 * with or without a window. The page shows History itself, and leaves out Open changes and Open in terminal, which its Changes and Console tabs
 * replace.
 */
export function pageOpens(window: CodeWindow | null, report: string | null): PageOpen[] {
  return [...(window?.file == null ? [] : [{ label: OPEN_IN_VSCODE, icon: 'vscode' }]), ...(report === null || report === '' ? [] : [{ label: OPEN_REPORT, icon: 'symbol-file', file: report }])];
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
