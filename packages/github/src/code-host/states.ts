import type { LinkState } from '@volant/domain/contract/linkKind';
import type { Gh } from '../gh.js';
import { isRecord } from '../response.js';

/** gh's message for an item number the repository does not have. */
const MISSING = /Could not resolve to an issue or pull request with the number of (\d+)/g;

/** The most items one query reads; GitHub allows more aliases, but a short query keeps one bad item's errors small. */
export const STATES_PER_QUERY = 50;

/** One query reading the state of each of `numbers` in a repository, each item aliased `i<number>`. */
export function statesQuery(numbers: readonly number[]): string {
  const items = numbers.map((number) => `i${number}: issueOrPullRequest(number: ${number}) { __typename ... on PullRequest { state isDraft isInMergeQueue } ... on Issue { state stateReason } }`);

  return `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${items.join(' ')} } }`;
}

/**
 * An item's state as the page colours it: a pull request merged, closed, in the merge queue, a draft or open; an issue open, closed as not
 * planned or a duplicate, else completed. Null for an item GitHub did not return or returned without its state.
 */
export function stateOf(raw: unknown): LinkState | null {
  if (!isRecord(raw)) {
    return null;
  }

  if (raw.__typename === 'PullRequest') {
    return raw.state === 'MERGED' ? 'merged' : raw.state === 'CLOSED' ? 'closed' : raw.state !== 'OPEN' ? null : raw.isInMergeQueue === true ? 'queued' : raw.isDraft === true ? 'draft' : 'open';
  }

  if (raw.__typename === 'Issue') {
    return raw.state === 'OPEN' ? 'open' : raw.state !== 'CLOSED' ? null : raw.stateReason === 'NOT_PLANNED' || raw.stateReason === 'DUPLICATE' ? 'not-planned' : 'completed';
  }

  return null;
}

/**
 * The states of items `numbers` of `owner/name`, by number, read `STATES_PER_QUERY` at a time; an item GitHub did not return, such as a
 * deleted one, is left out. An error names why GitHub could not be read.
 */
export async function readStates(gh: Gh, target: { owner: string; name: string; numbers: readonly number[] }, signal?: AbortSignal): Promise<{ states: Map<number, LinkState> } | { error: string }> {
  const states = new Map<number, LinkState>();

  for (let start = 0; start < target.numbers.length; start += STATES_PER_QUERY) {
    let numbers = target.numbers.slice(start, start + STATES_PER_QUERY);
    let answer = await gh(statesQuery(numbers), { owner: target.owner, name: target.name }, signal);

    // gh fails the whole read when an item does not exist, naming each missing number; the read is tried again without them.
    while ('error' in answer) {
      const missing = new Set([...answer.error.matchAll(MISSING)].map((match) => Number(match[1])));
      const rest = numbers.filter((number) => !missing.has(number));

      if (missing.size === 0 || rest.length === numbers.length) {
        return { error: answer.error };
      }

      numbers = rest;

      if (numbers.length === 0) {
        break;
      }

      answer = await gh(statesQuery(numbers), { owner: target.owner, name: target.name }, signal);
    }

    if ('error' in answer) {
      continue;
    }

    // An item GitHub could not resolve comes back null beside an error, and the others still answer.
    const body = answer.json as { data?: { repository?: unknown }; errors?: { message?: string }[] } | null;
    const repository = body?.data?.repository;

    if (!isRecord(repository)) {
      return { error: body?.errors?.[0]?.message ?? `GitHub has no repository ${target.owner}/${target.name} this sign-in can read.` };
    }

    for (const number of numbers) {
      const state = stateOf(repository[`i${number}`]);

      if (state !== null) {
        states.set(number, state);
      }
    }
  }

  return { states };
}
