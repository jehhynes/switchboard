/**
 * A pull request at a glance (PRD R92): `open`, `draft`, `merged` or `closed`; its review decision, `pending` while a review it needs is
 * outstanding, null when none is asked; and its latest commit's checks, null when it has none.
 */
export interface PullRequestStatus {
  state: 'open' | 'draft' | 'merged' | 'closed';
  review: 'approved' | 'changes-requested' | 'pending' | null;
  checks: 'passing' | 'failing' | 'running' | null;
}

/** The pull requests a code host read, by URL, or why the read failed. */
export type PullRequestsResult = { statuses: Record<string, PullRequestStatus> } | { error: string };

export type PullState = 'open' | 'merged' | 'closed' | 'queued';

export interface StackPull {
  number: number;
  state: PullState;
  url: string;
  /** The head branch's name and its commit on the host. */
  head: string;
  headSha: string;
  base: string;
  /** `owner/name` of the head branch's repository, null when the host no longer has it. */
  headRepo: string | null;
  /** The host no longer has the head branch. */
  branchDeleted: boolean;
}

export interface PullStack {
  number: number;
  /** The branch the stack's lowest member merges into. */
  trunk: string;
  /** Members lowest first, by the host's position. */
  members: (StackPull & { position: number })[];
  /** False when the host has more members than one page holds. */
  complete: boolean;
}

/** A branch's pull request and the native stack it is in (PRD R128). */
export type StackResult =
  /** The branch's open pull request, with its stack or null when it is in none. */
  | { state: 'found'; pr: StackPull; stack: PullStack | null }
  /** The branch has no open pull request; `closed` names its newest merged or closed one, `several` when more than one open one matches or the host has more than one page of them. */
  | { state: 'absent'; closed?: StackPull; several?: true }
  /** The host could not be read; `stop` when signing in or the rate limit failed, so no other read is tried this time. */
  | { state: 'unavailable'; reason: string; stop: boolean };

/** Where a branch's pull request is read: a work item's linked pull request, or the open one of `branch` in `repository` whose head is in `headRepository`. */
export type StackQuery = { pullRequest: string } | { repository: string; headRepository: string; branch: string };

/** A service that hosts repositories and their pull requests (PRD R92, R128). It reads and never writes. */
export interface CodeHost {
  /** Display name for stack read notices. */
  readonly label: string;
  /** The repository (`owner/name`) a remote URL, or a URL of one of its issues or pull requests, names on this host; null for another host's. */
  repositoryOf(url: string): string | null;
  /** Reads the pull requests at `urls`; one that is not this host's pull request, or that it cannot find, is left out. */
  pullRequests(urls: readonly string[]): Promise<PullRequestsResult>;
  /** Reads a branch's pull request and its stack; `signal` stops the read, which then answers `unavailable`. */
  stack(query: StackQuery, signal?: AbortSignal): Promise<StackResult>;
}
