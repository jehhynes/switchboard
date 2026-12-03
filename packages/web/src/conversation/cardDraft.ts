import type { CardDraft as SharedDraft } from '@switchboard/conversation/questions';


/**
 * What the page keeps of a question card beside the server's draft (PRD R103): a draft it changed whose `card-draft` the server has not echoed yet, a
 * Send under way, why the last was refused, and whether its header menu is open.
 */
export interface CardDraft {
  /** The draft as this page changed it, shown until the server's `questions` event follows; null once it has. */
  local: SharedDraft | null;
  /** `card-draft` posts not yet answered. */
  pending: number;
  /** Other text typed that no `card-draft` has carried yet, so a `questions` event leaves `local` alone until one does. */
  unsent?: boolean;
  /** The draft this page sent last, as `sameDraft` writes it, until a `questions` event carries it. */
  awaiting?: string | undefined;
  /** How many drafts this page has sent, so only the newest one's answer counts. */
  gen?: number;
  sending: boolean;
  /** The message the answer became, once the server took it. */
  sentId?: string | null;
  error: string | null;
  menuOpen: boolean;
}
