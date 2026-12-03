import type { CodeHost, PullRequestsResult, PullRequestStatus, SourceSettings, StackQuery, StackResult } from '@switchboard/core';
import { isRecord } from '../response.js';
import { spawnGh } from '../gh.js';
import type { Gh } from '../gh.js';
import { checkNodes, isChecks, ResponseError } from '../response.js';
import { readPullNumberStack, readPullStack } from './stack.js';

const UNEXPECTED = 'GitHub returned an unexpected response.';

/** How many pull requests one GraphQL query reads. */
const PULL_REQUESTS_PER_QUERY = 50;

const REMOTE = /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/;
const ITEM = /^https:\/\/github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)\/(?:issues|pull)\/\d+(?![\w-])/;
const PULL_REQUEST = /^https:\/\/github\.com\/([^/]+)\/([^/]+)\/pull\/(\d+)\/?$/i;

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

interface PullRequestNode {
  state: string;
  isDraft: boolean;
  reviewDecision: string | null;
  commits: { nodes: Array<{ commit: { statusCheckRollup: { state: string } | null } }> };
}

/** A pull request's GraphQL fields as Switchboard shows them. */
export function pullRequestStatus(node: PullRequestNode): PullRequestStatus {
  const checks = node.commits.nodes[0]?.commit.statusCheckRollup?.state ?? null;

  return {
    state: node.state === 'MERGED' ? 'merged' : node.state === 'CLOSED' ? 'closed' : node.isDraft ? 'draft' : 'open',
    review: node.reviewDecision === 'APPROVED' ? 'approved' : node.reviewDecision === 'CHANGES_REQUESTED' ? 'changes-requested' : node.reviewDecision === 'REVIEW_REQUIRED' ? 'pending' : null,
    checks: checks === 'SUCCESS' ? 'passing' : checks === 'FAILURE' || checks === 'ERROR' ? 'failing' : checks === 'PENDING' || checks === 'EXPECTED' ? 'running' : null,
  };
}

/** The status read of the pull request at `url`, null when GitHub has no such repository or pull request; throws for a malformed one. */
function pullRequestNodeOf(answer: unknown, url: string): PullRequestNode | null {
  if (answer === undefined) {
    throw new ResponseError(`GitHub returned the pull request reads without ${url}.`);
  }

  const node = isRecord(answer) ? answer.pullRequest : answer;

  if (node === null) {
    return null;
  }

  if (!isRecord(node) || typeof node.state !== 'string' || typeof node.isDraft !== 'boolean' || !(node.reviewDecision === null || typeof node.reviewDecision === 'string')) {
    throw new ResponseError(`GitHub returned pull request ${url} without its state, draft flag, review decision or checks.`);
  }

  checkNodes(node.commits, `the commits of pull request ${url}`, `pull request ${url}`, 'state, draft flag, review decision or checks', (one) => isRecord(one.commit) && isChecks(one.commit.statusCheckRollup));

  return node as unknown as PullRequestNode;
}

/** The pull requests among `urls`, each once, with its owner, name and number. */
function pullRequestsOf(urls: readonly string[]): { url: string; owner: string; name: string; number: number }[] {
  return [...new Set(urls)].flatMap((url) => {
    const match = PULL_REQUEST.exec(url);

    return match === null ? [] : [{ url, owner: match[1]!, name: match[2]!, number: Number(match[3]) }];
  });
}

/**
 * The review decision, checks and state of the pull requests at `urls` (PRD R92), read through `gh` in one query per 50 with aliases; a URL that
 * is not a GitHub pull request, or that GitHub does not find, is left out. A failed or malformed read is an error.
 */
export async function readPullRequests(gh: Gh, urls: readonly string[]): Promise<PullRequestsResult> {
  const wanted = pullRequestsOf(urls);
  const statuses: Record<string, PullRequestStatus> = {};

  try {
    for (let start = 0; start < wanted.length; start += PULL_REQUESTS_PER_QUERY) {
      const batch = wanted.slice(start, start + PULL_REQUESTS_PER_QUERY);
      // Owners and names go in as JSON strings, which are valid GraphQL strings, and numbers as numbers.
      const fields = batch.map((one, index) => `p${index}: repository(owner: ${JSON.stringify(one.owner)}, name: ${JSON.stringify(one.name)}) { pullRequest(number: ${one.number}) { state isDraft reviewDecision commits(last: 1) { nodes { commit { statusCheckRollup { state } } } } } }`);
      const result = await gh(`query { ${fields.join(' ')} }`, {});

      if ('error' in result) {
        return result;
      }

      const data = (result.json as { data?: unknown } | null)?.data;

      if (!isRecord(data)) {
        return { error: UNEXPECTED };
      }

      batch.forEach((one, index) => {
        const node = pullRequestNodeOf(data[`p${index}`], one.url);

        if (node !== null) {
          statuses[one.url] = pullRequestStatus(node);
        }
      });
    }
  } catch (error) {
    return { error: error instanceof ResponseError ? error.message : UNEXPECTED };
  }

  return { statuses };
}

/**
 * GitHub as a code host: pull request status and stacks, read through the `gh` of the GitHub source whose repository it is, else the default
 * `gh` and its sign-in, whether or not that source is on (PRD R92, R128).
 */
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

  /** Reads the pull requests with one `gh` per `ghPath`; a failed read of any is an error. */
  async pullRequests(urls: readonly string[]): Promise<PullRequestsResult> {
    const byPath = new Map<string, string[]>();

    for (const one of pullRequestsOf(urls)) {
      const path = this.ghPathOf(`${one.owner}/${one.name}`);

      byPath.set(path, [...(byPath.get(path) ?? []), one.url]);
    }

    const statuses: Record<string, PullRequestStatus> = {};

    for (const [path, wanted] of byPath) {
      const result = await readPullRequests(this.spawn(path), wanted);

      if ('error' in result) {
        return result;
      }

      Object.assign(statuses, result.statuses);
    }

    return { statuses };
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
}

/** The GitHub code host, reading each repository with the `ghPath` of the GitHub source in `sources()` that names it. */
export function githubCodeHost(sources: () => Record<string, SourceSettings>): CodeHost {
  return new GithubCodeHost((repo) => githubGhPath(sources(), repo));
}
