import type { Ticket, Triage, WorkItem } from './model.js';

// Types and values the transitions share, kept apart from the store so a transition module imports no persistence code
// (target-architecture.md § 3.1, § 4.2).

export type NewTicket = Omit<Ticket, 'id' | 'adhocKey' | 'repo'> & { adhocKey?: string | null; repo?: string };
export type NewWorkItem = Omit<WorkItem, 'id'>;
export type NewTriage = Omit<Triage, 'id'>;

/**
 * What a transition returns: why it refuses the event, or the changes to write. A transition that records what happened in History returns
 * its typed `fact` with them, which its area's formatter words (target-architecture.md § 4.3).
 */
export type Outcome<Changes, Fact = never> = { refused: string } | ([Fact] extends [never] ? { changes: Changes } : { changes: Changes; fact: Fact });

/** Ends a snooze, so the ticket leaves the Snoozed group (PRD R49). */
export const UNSNOOZED = { snoozed: false, snoozedUntil: null, snoozeComment: null } as const;
