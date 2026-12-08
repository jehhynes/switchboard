import type { CardDraft as SharedDraft } from '@switchboard/shared/routes/questionRoutes';

/**
 * What the page draws of a question card beside the server's draft (PRD R103): a draft it changed whose `card-draft` the server has not echoed
 * yet, a Send under way and why the last was refused.
 */
export interface CardDraft {
  /** The draft as this page changed it, shown until the server's `questions` event follows; null once it has. */
  readonly local: SharedDraft | null;
  readonly sending: boolean;
  readonly error: string | null;
}
