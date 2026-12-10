// Moves settings.json's old repo roots, `sources.<name>.repoRoot` and `schedules.<name>.repoRoot`, into the `repos` list once.
import { samePath } from '@volant/domain/git/repo';
import { absolutePath } from '@volant/domain/settings/settings';
import { builtInSource } from '@volant/domain/sources/builtInSources';

type JsonObject = Record<string, unknown>;

/** The moved file's value, with one line per moved key for the log; or why the file cannot be moved; null when it holds no old key. */
export type RepoRootMove = { value: JsonObject; lines: string[] } | { refused: string } | null;

const isObject = (value: unknown): value is JsonObject => typeof value === 'object' && value !== null && !Array.isArray(value);

/** An entry of the list being built: `short` for one named after its folder by this move, which a repository that a source names may take over. */
interface Entry {
  name: string;
  folder: string;
  short: boolean;
  /** The entry as settings.json held it already, kept as it is. */
  kept?: unknown;
}

class Refused extends Error {}

/** A folder's last part as a `repos` name: lowercased, other characters turned to `-`, without leading dots or dashes. */
function folderName(folder: string): string {
  const last = folder.split(/[\\/]/).filter((part) => part !== '').at(-1) ?? '';
  const name = last.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^[-.]+|-+$/g, '');

  return name === '' ? 'repo' : name;
}

/**
 * `file` without its old repo root keys, and without a built-in source section they leave empty, so the rest of a file that still holds them
 * can be read, such as the plugins it names, before the plugins' repositories let them move.
 */
export function withoutRepoRoots(file: unknown): unknown {
  if (!isObject(file)) {
    return file;
  }

  const value = structuredClone(file);

  for (const key of ['sources', 'schedules']) {
    const section = value[key];

    if (!isObject(section)) {
      continue;
    }

    for (const [name, entry] of Object.entries(section)) {
      if (isObject(entry) && Object.hasOwn(entry, 'repoRoot')) {
        delete entry['repoRoot'];

        if (key === 'sources' && builtInSource(name) !== null && Object.keys(entry).length === 0) {
          delete section[name];
        }
      }
    }
  }

  return value;
}

/** `{owner}` and `{name}` of a pattern filled from `owner/name`. */
function fill(pattern: string, repo: string): string {
  const [owner = '', name = ''] = repo.split('/');

  return pattern.replace('{owner}', owner).replace('{name}', name);
}

/**
 * Moves the old repo roots of `file`, settings.json's parsed value, into `repos`, after any entries it lists already: sources in file order, a
 * built-in source's folder at its place, then schedules. `identities` holds each source's default repository as its kind describes it, `stored`
 * the repositories with tickets in each source, and `home` the folder a leading `~` stands for.
 *
 * - A literal folder on a source whose kind names a default repository lists that repository; a `{name}` pattern lists the default repository
 *   and each stored one, whether or not its folder holds a checkout yet.
 * - Any other literal folder is listed under its folder's name, or reuses the entry with that folder; the source names it in `repository`, a
 *   schedule in `repo`.
 * - An empty value is dropped. A relative folder, or two repositories that reach one folder, refuse the move.
 */
export function moveRepoRoots(file: unknown, identities: Readonly<Record<string, string>>, stored: Readonly<Record<string, readonly string[]>>, home: string): RepoRootMove {
  if (!isObject(file)) {
    return null;
  }

  const holdsRoot = (section: unknown) => isObject(section) && Object.values(section).some((entry) => isObject(entry) && Object.hasOwn(entry, 'repoRoot'));

  if (!holdsRoot(file['sources']) && !holdsRoot(file['schedules'])) {
    return null;
  }

  const value = structuredClone(file);
  const listed = value['repos'] ?? [];

  if (!Array.isArray(listed)) {
    return { refused: 'repos must be a list of repositories, each with a name and a folder.' };
  }

  const malformed = listed.findIndex((kept: unknown) => !isObject(kept) || typeof kept['name'] !== 'string' || typeof kept['folder'] !== 'string');

  // Refused rather than dropped, so the move never loses an entry the operator wrote.
  if (malformed !== -1) {
    return { refused: `repos[${malformed}] must have a name and a folder.` };
  }

  const entries: Entry[] = (listed as JsonObject[]).map((kept) => ({ name: kept['name'] as string, folder: kept['folder'] as string, short: false, kept }));
  // The keys that name an entry, so one an entry's rename takes is updated.
  const references: Array<{ holder: JsonObject; key: string }> = [];
  const lines: string[] = [];

  const folderOf = (raw: unknown, path: string): string | null => {
    if (typeof raw !== 'string') {
      throw new Refused(`${path} must be a string.`);
    }

    if (raw === '') {
      return null;
    }

    const folder = raw === '~' || raw.startsWith('~/') || raw.startsWith('~\\') ? home + raw.slice(1) : raw;

    if (!absolutePath(folder)) {
      throw new Refused(`${path} is not an absolute path; set it to one, then restart.`);
    }

    return folder;
  };

  const listRepository = (repo: string, folder: string, path: string): void => {
    const named = entries.find((entry) => entry.name === repo);

    if (named !== undefined) {
      if (!samePath(named.folder, folder)) {
        throw new Refused(`${path} gives ${repo} the folder ${folder}, but it already has ${named.folder}; remove one of them, then restart.`);
      }

      return;
    }

    const placed = entries.find((entry) => samePath(entry.folder, folder));

    if (placed === undefined) {
      entries.push({ name: repo, folder, short: false });
    } else if (placed.short) {
      for (const reference of references.filter(({ holder, key }) => holder[key] === placed.name)) {
        reference.holder[reference.key] = repo;
      }

      placed.name = repo;
      placed.short = false;
    } else {
      throw new Refused(`${placed.name} and ${repo} both use ${folder}; list one of them in Settings › Repositories and remove the other's repoRoot.`);
    }
  };

  const listFolder = (folder: string): string => {
    const placed = entries.find((entry) => samePath(entry.folder, folder));

    if (placed !== undefined) {
      return placed.name;
    }

    const base = folderName(folder);
    let name = base;

    for (let suffix = 2; entries.some((entry) => entry.name === name); suffix++) {
      name = `${base}-${suffix}`;
    }

    entries.push({ name, folder, short: true });
    return name;
  };

  const refer = (holder: JsonObject, key: string, name: string): void => {
    holder[key] = name;
    references.push({ holder, key });
  };

  try {
    const sources = isObject(value['sources']) ? value['sources'] : {};

    for (const [name, source] of Object.entries(sources)) {
      if (!isObject(source) || !Object.hasOwn(source, 'repoRoot')) {
        continue;
      }

      const path = `sources.${name}.repoRoot`;
      const raw = source['repoRoot'];
      const folder = folderOf(raw, path);
      const builtIn = builtInSource(name) !== null;

      delete source['repoRoot'];

      if (builtIn && Object.keys(source).length === 0) {
        delete sources[name];
      }

      if (folder === null) {
        lines.push(`dropped ${path}, which was empty.`);
        continue;
      }

      const repository = builtIn ? '' : (identities[name] ?? '');

      if (folder.includes('{name}')) {
        const repos = [...new Set([repository, ...(stored[name] ?? [])])].filter((repo) => repo !== '');

        for (const repo of repos) {
          listRepository(repo, fill(folder, repo), path);
        }

        lines.push(repos.length === 0 ? `dropped ${path} ${String(raw)}: no repository has tickets in it yet.` : `moved ${path} ${String(raw)} to repos ${repos.join(', ')}.`);
      } else if (repository !== '') {
        listRepository(repository, folder, path);
        lines.push(`moved ${path} ${String(raw)} to repos ${repository}.`);
      } else {
        const entry = listFolder(folder);

        if (!builtIn) {
          refer(source, 'repository', entry);
        }

        lines.push(`moved ${path} ${String(raw)} to repos ${entry}.`);
      }
    }

    const schedules = isObject(value['schedules']) ? value['schedules'] : {};

    for (const [name, schedule] of Object.entries(schedules)) {
      if (!isObject(schedule) || !Object.hasOwn(schedule, 'repoRoot')) {
        continue;
      }

      const path = `schedules.${name}.repoRoot`;
      const raw = schedule['repoRoot'];
      const folder = folderOf(raw, path);

      delete schedule['repoRoot'];

      if (folder === null) {
        lines.push(`dropped ${path}, which was empty.`);
        continue;
      }

      const entry = listFolder(folder);

      refer(schedule, 'repo', entry);
      lines.push(`moved ${path} ${String(raw)} to repos ${entry}.`);
    }
  } catch (error) {
    if (error instanceof Refused) {
      return { refused: error.message };
    }

    throw error;
  }

  value['repos'] = entries.map((entry) => entry.kept ?? { name: entry.name, folder: entry.folder });

  return { value, lines };
}
