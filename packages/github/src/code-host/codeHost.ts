import type { CodeHost, StackQuery, StackResult } from '@volant/domain/contract/codeHost';
import type { SourceSettings } from '@volant/domain/settings/settings';
import { spawnGh } from '../gh.js';
import type { Gh } from '../gh.js';
import type { LinkState } from '@volant/domain/contract/linkKind';
import { readPullNumberStack, readPullStack } from './stack.js';
import { readStates } from './states.js';

const REMOTE = /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/;
const ITEM = /^https:\/\/github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)\/(?:issues|pull)\/\d+(?![\w-])/;
const PULL_REQUEST = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)\/?$/i;
/** gh failures that would fail every other read with the same sign-in. */
const STOPS = /not signed in|rate limit|submitted too quickly|HTTP 403/i;
const NUMBERED = /^https:\/\/github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)\/(?:issues|pull)\/(\d+)$/;

/** `owner/name` of a GitHub remote URL, or null. */
export function githubRepo(url: string): { owner: string; name: string } | null {
  const match = REMOTE.exec(url.trim());

  return match === null ? null : { owner: match[1]!, name: match[2]! };
}

/** The `ghPath` of the GitHub source that reads `repo` (`owner/name`), else the default `gh` and its sign-in. */
export function githubGhPath(sources: Record<string, SourceSettings>, repo: string): string {
  // Read from the options as set, so a source whose other settings are incomplete, or that is off, still lends its gh.
  for (const source of Object.values(sources)) {
    const { repo: named, ghPath } = source.options;

    if (source.kind === 'github' && typeof named === 'string' && named.toLowerCase() === repo.toLowerCase() && typeof ghPath === 'string' && ghPath !== '') {
      return ghPath;
    }
  }

  return 'gh';
}

/** Reads stacks with the GitHub source’s gh for the repository, else the default gh. */
export class GithubCodeHost implements CodeHost {
  readonly label = 'GitHub';
  constructor(
    /** The `ghPath` that reads a repository (`owner/name`). */
    private readonly ghPathOf: (repo: string) => string,
    private readonly spawn: (ghPath: string) => Gh = spawnGh,
  ) {}

  repositoryOf(url: string): string | null {
    const remote = githubRepo(url);
    const item = remote === null ? ITEM.exec(url) : null;

    return remote !== null ? `${remote.owner}/${remote.name}` : item === null ? null : `${item[1]!}/${item[2]!}`;
  }

  stack(query: StackQuery, signal?: AbortSignal): Promise<StackResult> {
    if ('pullRequest' in query) {
      const match = PULL_REQUEST.exec(query.pullRequest);

      if (match === null) {
        return Promise.resolve({ state: 'unavailable', reason: `${query.pullRequest} is not a GitHub pull request.`, stop: false });
      }

      const [owner, name] = [match[1]!, match[2]!];

      return readPullNumberStack(this.spawn(this.ghPathOf(`${owner}/${name}`)), { owner, name, number: Number(match[3]) }, signal);
    }

    const [owner = '', name = ''] = query.repository.split('/');

    return readPullStack(this.spawn(this.ghPathOf(query.repository)), { owner, name, head: query.branch, headRepo: query.headRepository }, signal);
  }

  /**
   * One read per repository, with its source's gh. A repository that cannot be read leaves its links unread; a sign-in or rate limit failure
   * leaves every repository after it unread too, as the same sign-in would fail them.
   */
  async states(urls: readonly string[], signal?: AbortSignal): Promise<{ states: Record<string, LinkState>; unread: Record<string, string> }> {
    const byRepo = new Map<string, Map<number, string[]>>();

    for (const url of urls) {
      const match = NUMBERED.exec(url);

      if (match === null) {
        continue;
      }

      const repo = `${match[1]!}/${match[2]!}`.toLowerCase();
      const numbers = byRepo.get(repo) ?? new Map<number, string[]>();

      numbers.set(Number(match[3]), [...(numbers.get(Number(match[3])) ?? []), url]);
      byRepo.set(repo, numbers);
    }

    const states: Record<string, LinkState> = {};
    const unread: Record<string, string> = {};
    let stopped: string | null = null;

    for (const [repo, numbers] of byRepo) {
      const [owner = '', name = ''] = repo.split('/');
      const read: Awaited<ReturnType<typeof readStates>> = stopped !== null ? { error: stopped } : await readStates(this.spawn(this.ghPathOf(repo)), { owner, name, numbers: [...numbers.keys()] }, signal);

      if ('error' in read) {
        stopped ??= STOPS.test(read.error) ? read.error : null;

        for (const url of [...numbers.values()].flat()) {
          unread[url] = read.error;
        }

        continue;
      }

      for (const [number, state] of read.states) {
        for (const url of numbers.get(number)!) {
          states[url] = state;
        }
      }
    }

    return { states, unread };
  }}

/** The GitHub code host, reading each repository with the `ghPath` of the GitHub source in `sources()` that names it. */
export function githubCodeHost(sources: () => Record<string, SourceSettings>): CodeHost {
  return new GithubCodeHost((repo) => githubGhPath(sources(), repo));
}
