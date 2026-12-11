import { sessionFolderKey } from '../conversation/conversation.js';
import type { Ticket } from '../model.js';
import type { Settings, SourceSettings } from '../settings/settings.js';

/** A repo path as Windows compares it: either separator, any case, no trailing separator. */
export function pathKey(path: string): string {
  return path.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
}

/** Compares repo paths as Windows does (`pathKey`). */
export function samePath(a: string, b: string): boolean {
  return pathKey(a) === pathKey(b);
}

/** A source's default repository, `owner/name` in lowercase, as its kind describes it. Empty when it has none. */
export function defaultRepository(source: SourceSettings | undefined): string {
  return source?.identity?.defaultRepository?.repository ?? '';
}

/** A ticket's repository: its own, or its source's default repository when it records none. */
export function repoOf(settings: Pick<Settings, 'sources'>, ticket: Pick<Ticket, 'source' | 'repo'>): string {
  return ticket.repo || defaultRepository(settings.sources[ticket.source]);
}

/** The `repos` entry a ticket's work runs in: its repository, else its source's `repository`, for a source whose tickets name none; empty for neither. */
export function listedName(settings: Pick<Settings, 'sources'>, ticket: Pick<Ticket, 'source' | 'repo'>): string {
  return repoOf(settings, ticket) || (settings.sources[ticket.source]?.repository ?? '');
}

/** The repository a ticket's work is in: a repository's name, such as `acme/app`, or a folder no `repos` entry holds. */
export type TicketRepository = { name: string } | { folder: string };

/**
 * The repository a ticket's work is in: {@link listedName} when it gives one; else, for a ticket with its own folder (ad-hoc, schedule or
 * reported), the `repos` entry whose folder is that folder or holds it, the deepest one, else that folder; null for neither. Folders compare as
 * New session compares them (`sessionFolderKey`); `realFolders` gives each entry's real path by name, which new work records.
 */
export function ticketRepository(
  settings: Pick<Settings, 'sources' | 'repos'>,
  ticket: Pick<Ticket, 'source' | 'repo' | 'repoRoot'>,
  realFolders: Readonly<Record<string, string>> = {},
): TicketRepository | null {
  const name = listedName(settings, ticket);

  if (name !== '') {
    return { name };
  }

  if (ticket.repoRoot === '') {
    return null;
  }

  // New work records a folder's real path, so each listed folder counts as written and as its real path.
  const folder = sessionFolderKey(ticket.repoRoot);
  const holders = settings.repos.flatMap((entry) => [entry.folder, realFolders[entry.name] ?? ''].filter((one) => one !== '').map((one) => ({ name: entry.name, key: sessionFolderKey(one).replace(/\/+$/, '') })))
    .filter(({ key }) => folder === key || folder.startsWith(`${key}/`));
  const deepest = holders.sort((a, b) => b.key.length - a.key.length)[0];

  return deepest === undefined ? { folder: ticket.repoRoot } : { name: deepest.name };
}

/** Where a ticket's work runs: `repo` names the `repos` entry the folder came from, null for the ticket's own folder. */
export type RootResult = { root: string; repo: string | null } | { error: string };

/**
 * A ticket's repo root: its own `repoRoot` when it has one, as an ad-hoc, schedule or reported ticket does; else the folder of the `repos`
 * entry {@link listedName} names.
 */
export function ticketRoot(settings: Pick<Settings, 'sources' | 'repos'>, ticket: Pick<Ticket, 'source' | 'repo' | 'repoRoot'>): RootResult {
  if (ticket.repoRoot !== '') {
    return { root: ticket.repoRoot, repo: null };
  }

  const name = listedName(settings, ticket);

  if (name === '') {
    return { error: `sources.${ticket.source}.repository is not set. Choose the repository its tickets run in, then retry.` };
  }

  const entry = settings.repos.find((one) => one.name === name);

  return entry === undefined ? { error: `${name} is not in Settings › Repositories. Add it with its folder, then retry.` } : { root: entry.folder, repo: name };
}
