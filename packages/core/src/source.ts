import type { Ticket, TicketBlocker } from './model.js';
import type { FocusPage } from './playbook.js';

/** One ticket from a complete poll. A ticket of the source missing from the poll is not in the assigned state. */
export interface PolledTicket {
  sourceKey: string;
  /** The reference people use, such as `#123` or `T456`; the source sets it (`{{ticket.ref}}`). */
  ref: string;
  /** The repository, `owner/name` in lowercase, for a source with repositories; empty otherwise. */
  repo: string;
  sourceId: string | null;
  title: string;
  url: string;
  assigned: boolean;
  /** Unclaimed in a queue the operator works, so they may pick it (PRD R47). Never true with `assigned`. */
  pool: boolean;
  /** When the customer has waited since, such as Zoho's `customerResponseTime`; it orders the pool (PRD R27). */
  sortAt: number | null;
  /** When the ticket last entered the source's scope, as the source records it, such as a Zoho ticket's move to its scope value; null when unknown (PRD R27). */
  enteredAt: number | null;
  /** The open issues blocking the ticket (PRD R90); a source that does not read them omits it. */
  blockers?: TicketBlocker[];
}

/** A complete read of the source's tickets, or why the read failed or was incomplete. A failed read changes nothing. */
export type PollResult = { tickets: PolledTicket[] } | { error: string };

/** A link the source found for the ticket, such as the pull request that closes a GitHub issue (PRD R52). */
export interface SourceLink {
  label: string;
  target: string;
  /** Found in the ticket's text rather than tied to the work, as a GitHub issue a Zoho note names is (PRD R61). */
  mentioned?: boolean;
}

/** A page or comment the triage context tags with `id`, such as `[c3]`, which triage can return as the focus (PRD R79). */
export interface Anchor {
  /** `ticket`, `pr`, or `c1`, `c2`… in time order. */
  id: string;
  url: string;
  page: FocusPage;
}

/**
 * A warning does not fail triage; the hub logs it. Without `anchors`, the ticket is the only focus. `activityAt` is the time of the latest
 * activity by anyone but the operator that can ask for an action, such as a comment, or null when there is none (PRD R80); a source without it omits it.
 */
export type ContextResult = { context: string; links?: SourceLink[]; anchors?: Anchor[]; warning?: string; activityAt?: number | null } | { error: string };

/** A reported link checked against its ticket: refused with the reason, or not (PRD R52); an error leaves it unchecked. */
export type LinkCheck = { refused: string | null } | { error: string };

/** The ticket at a URL a ticket report names (PRD R83), as the source reads it, or why the read failed. */
export type TicketLookup = { ticket: { sourceKey: string; ref: string; repo: string; title: string; url: string; open: boolean } } | { error: string };

export type AssignmentLookup = { ticket: Extract<TicketLookup, { ticket: unknown }>['ticket']; assignmentKey: string | null; assigned: boolean } | { error: string };

/**
 * A pull request at a glance (PRD R92): `open`, `draft`, `merged` or `closed`; its review decision, `pending` while a review it needs is
 * outstanding, null when none is asked; and its latest commit's checks, null when it has none.
 */
export interface PullRequestStatus {
  state: 'open' | 'draft' | 'merged' | 'closed';
  review: 'approved' | 'changes-requested' | 'pending' | null;
  checks: 'passing' | 'failing' | 'running' | null;
}

/** The pull requests a source read, by URL, or why the read failed. */
export type PullRequestsResult = { statuses: Record<string, PullRequestStatus> } | { error: string };

/** A source plugin (PRD R1). It reads and never writes. */
export interface Source {
  /** The settings key, such as `github`. */
  readonly name: string;
  /** `current` holds the source's tickets that are assigned or in the pool now, as the store keeps them. */
  poll(current: readonly Ticket[]): Promise<PollResult>;
  /** The triage context: the ticket's text, clipped and formatted for the classifier. */
  context(ticket: Ticket): Promise<ContextResult>;
  /**
   * The ticket key a worktree's branch in `repo`, `owner/name` in lowercase or empty, names by convention, or null (PRD R25). A source
   * without it has no worktrees linked by branch name.
   */
  keyOfBranch?(branch: string, repo: string): string | null;
  /** Checks a link a session reports for the ticket; a source without it accepts every link (PRD R52). */
  checkLink?(ticket: Ticket, target: string): Promise<LinkCheck>;
  /** Reads the ticket at `url`, or answers null when the URL is not one of this source's tickets, such as an issue on another board (PRD R83). */
  ticketAt?(url: string): Promise<TicketLookup | null>;
  /**
   * Actual operator assignment, independent of status; null for another source's URL, or, unless `anyBoard`, for an issue outside the
   * source's board (PRD R85). A registered ticket is read with `anyBoard`, so leaving the board does not fail the poll.
   */
  assignmentAt?(url: string, anyBoard?: boolean): Promise<AssignmentLookup | null>;
  /** Reads the pull requests at `urls`; one that is not this source's, or that it cannot find, is left out (PRD R92). */
  pullRequests?(urls: readonly string[]): Promise<PullRequestsResult>;
}
