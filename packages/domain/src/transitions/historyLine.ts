/** The filter chips of History (PRD R59). */
export type HistoryCategory = 'state' | 'you' | 'session' | 'report' | 'triage' | 'ticket';

/** The entry History shows for a fact (PRD R59), which the fact's formatter builds beside the transition that writes it. */
export interface HistoryLine {
  category: HistoryCategory;
  icon: string;
  text: string;
  tone?: 'error' | 'warning' | 'success' | 'accent';
  /** Longer text shown under the entry. */
  detail?: string | null;
  /** Links to open: an http(s) URL or a file. */
  links?: readonly { label: string; target: string }[];
  /** A folder to open, such as a reported worktree. */
  folder?: string;
  /** A stage report's entry, which names the state the report stored. */
  stage?: true;
  /** Lines shown after the event's change lines. An empty `text` has no headline of its own, so the entry's first line heads it. */
  lines?: readonly string[];
  /** The fields of the event's changes the line already says, or `*` for all, which History does not list again. */
  says?: readonly string[];
}

/** Records a fact in the current event's History, in its transaction. */
export interface FactLog<Fact> {
  recordFact(fact: Fact): void;
}
