import type { Ticket, TicketBlocker } from '../model.js';
import type { Field } from '@switchboard/shared/settings/field';
import type { SourceIcon } from '@switchboard/shared/routes/listHeaderRoutes';

/** One ticket from a complete poll. A ticket of the source missing from the poll is not in the assigned state. */
export interface PolledTicket {
  sourceKey: string;
  /** The reference people use, such as `#123` or `T456`; the source sets it (`{{ticket.ref}}`). */
  ref: string;
  /** The issue number, such as `123` (`{{ticket.number}}`); a source without one omits it. */
  number?: string;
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
 * A warning does not fail triage; the server logs it. Without `anchors`, the ticket is the only focus. `activityAt` is the time of the latest
 * activity by anyone but the operator that can ask for an action, such as a comment, or null when there is none (PRD R80); a source without it omits it.
 */
export type ContextResult = { context: string; links?: SourceLink[]; anchors?: Anchor[]; warning?: string; activityAt?: number | null } | { error: string };

/** A reported link checked against its ticket: refused with the reason, or not (PRD R52); an error leaves it unchecked. */
export type LinkCheck = { refused: string | null } | { error: string };

/** The ticket at a URL a claim report names (PRD R85), its actual operator assignment, or why the read failed. */
export type AssignmentLookup =
  | { ticket: { sourceKey: string; ref: string; number?: string; repo: string; title: string; url: string; open: boolean }; assignmentKey: string | null; assigned: boolean }
  | { error: string };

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
  /**
   * Actual operator assignment, independent of status; null for another source's URL, or, unless `anyBoard`, for an issue outside the
   * source's board (PRD R85). A claimed ticket is read with `anyBoard`, so leaving the board does not fail the poll.
   */
  assignmentAt?(url: string, anyBoard?: boolean): Promise<AssignmentLookup | null>;
}

/**
 * A source's own key at fault: its path under the source, such as `repo` or `labels.acme/app`, and the text after it, such as
 * `must be set to owner/name.`; the server shows `sources.<name>.<path> <text>`, as `sources.github.repo must be set to owner/name.`.
 */
export interface SourceOptionsIssue {
  path: string;
  text: string;
}

/** A source's own keys read: the value `create` takes, or each key at fault, at least one. */
export type SourceOptionsParse<T> = { value: T; issues: readonly [] } | { value: null; issues: readonly SourceOptionsIssue[] };

/** A source kind's settings, declared once: the parse that load, check and save use, and the fields the Settings editor draws. */
export interface SourceSettingsSchema<T> {
  /** Reads the keys settings.json holds beside the source's common keys. */
  parse(options: Record<string, unknown>): SourceOptionsParse<T>;
  fields: readonly Field[];
}

/** What the server gives a plugin to build a source. */
export interface SourcePluginContext {
  /** The bash executable that runs the operator's commands, such as Git Bash on Windows. */
  bash: string;
  /** Each distinct link of a kind the server knows in the texts, in order of first appearance, such as the GitHub issues a ticket's thread names (PRD R61). */
  findLinks(texts: readonly string[]): SourceLink[];
}

/**
 * A source plugin (PRD R1): a built-in one, or the default export of a module that `plugins` names. The server reads a source's own keys with
 * `settings.parse` and builds a source whose keys are valid with `create`.
 */
export interface SourcePlugin<T = unknown> {
  /** Lowercase letters, digits and hyphens, such as `github`. */
  kind: string;
  /** The name the page shows, such as `GitHub`. */
  label: string;
  icon?: SourceIcon;
  /** What ticket keys of the source named after the kind start with in place of its name, such as `gh` in `gh 18941`. */
  keyLabel?: string;
  settings: SourceSettingsSchema<T>;
  /** The default repository, repository labels and claims these keys give, also when they are invalid; a kind without it gives none. */
  describe?(options: Record<string, unknown>): SourceIdentity;
  /** The source `name`, from the value `settings.parse` gave. */
  create(name: string, value: T, ports: SourcePluginContext): Source;
}

/** A setting of a source's `options` that names a repository, such as its default repository or a label for one. */
export interface SourceRepository {
  /** `owner/name` in lowercase. */
  repository: string;
  /** The option key that names it, with `.` for a nested key, such as `repo` or `labels.acme/app`. */
  setting: string;
}

/** What shared code knows of a source from its own keys. */
export interface SourceIdentity {
  /** The repository bare keys mean (PRD R44); null when the source has none. */
  defaultRepository: SourceRepository | null;
  /** Each repository's short name on rows (PRD R27). */
  labels: (SourceRepository & { label: string })[];
  /** What no other source may read, such as a project board, even while either is off (PRD R3). */
  claims: { name: string; setting: string }[];
}

/** The pages a task playbook's focus can name. */
export const FOCUS_PAGES = ['ticket', 'pr'] as const;

/** The page a task playbook's work is done on, which its focus must be on (PRD R79). */
export type FocusPage = (typeof FOCUS_PAGES)[number];
