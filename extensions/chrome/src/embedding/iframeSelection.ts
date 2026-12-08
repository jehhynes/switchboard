import { frameUrl } from '@switchboard/shared/routes/embedding';
export interface HostSelection { workItemId: number; url: string }
/** The work item and link a launch fragment selects, or null for a fragment without a valid pair. */
export function selectionOf(href: string): HostSelection | null {
  const target = new URL(href);
  const params = new URLSearchParams(target.hash.slice(1));
  const workItemId = Number(params.get('workItemId'));
  const url = params.get('url');
  if (!Number.isSafeInteger(workItemId) || workItemId <= 0) return null;
  return frameUrl(url, target.searchParams.get('origin') ?? undefined) ? { workItemId, url } : null;
}
/** Consumes a launch fragment once, so an app reload cannot replay an old selection. */
export function consumeSelection(href: string, send: (selection: HostSelection) => void, replace: (url: string) => void): boolean {
  const selection = selectionOf(href);
  if (selection === null) return false;
  const target = new URL(href);
  send(selection);
  target.hash = '';
  replace(target.href);
  return true;
}
