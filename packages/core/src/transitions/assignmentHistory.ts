import { adhocIdentity } from '../sources/builtInSources.js';
import type { HistoryLine } from './historyLine.js';

// The facts the assignment transitions (`assignment.ts`) and a session's handled-assignment and ticket reports record, and their History
// entries, kept apart from the transitions so History's formatters import no settings or flow code.

/** What an assignment transition records in History (PRD R59). */
export type AssignmentFact =
  /** `playbook`: the operator's choice in place of triage's (PRD R35); `guidance`: the operator's guidance (PRD R77). */
  | { type: 'picked'; playbook: string | null; guidance: string | null }
  | { type: 'pool-retriaged' }
  /** Handled assignments the poll ended (PRD R85). */
  | { type: 'handled-released'; released: { ticketId: number; reason: 'unassigned' | 'reassigned' }[] }
  /** A session reported that it handles the ticket's assignment, or released it (PRD R85). */
  | { type: 'handled-reported'; release: boolean }
  /**
   * A ticket report (PRD R83): the source's ticket and the playbook it names; `from`: the ad-hoc ticket the work moved from, null for a report
   * that moved nothing, such as a retry after a lost reply.
   */
  | { type: 'ticket-reported'; source: string; sourceKey: string; playbook: string | null; from: { sourceKey: string; repoRoot: string } | null };

/** A ticket as History names it: its source and key, or an ad-hoc ticket's folder and key. */
export type TicketKey = (ticket: { source: string; sourceKey: string; repoRoot?: string }) => string;

/** An assignment fact's History entry on the ticket `ticketId`, or null when the fact does not name it; `key` names a ticket. */
export function assignmentLine(fact: AssignmentFact, ticketId: number, key: TicketKey): HistoryLine | null {
  switch (fact.type) {
    case 'picked': {
      const text = `You picked it from the pool${fact.playbook === null ? '' : ` as ${fact.playbook}`}`;

      return fact.guidance === null
        ? { category: 'you', icon: 'pin', text, tone: 'accent' }
        : { category: 'you', icon: 'pin', text: `${text} with guidance`, detail: fact.guidance, tone: 'accent' };
    }
    case 'pool-retriaged':
      return { category: 'you', icon: 'filter', text: 'You asked to triage the pool ticket again', tone: 'accent' };
    case 'handled-released': {
      const release = fact.released.find((entry) => entry.ticketId === ticketId);

      return release === undefined
        ? null
        : { category: 'ticket', icon: 'issues', text: release.reason === 'unassigned' ? 'Handled assignment ended: unassigned' : 'Handled assignment ended: assigned again', says: ['handledAssignmentKey'] };
    }
    case 'handled-reported':
      return { category: 'report', icon: 'issues', text: fact.release ? 'Released the handled assignment' : 'Registered the assignment as already handled' };
    // The ticket's own field changes are the move itself, so the entry lists none.
    case 'ticket-reported': {
      const target = `${key({ source: fact.source, sourceKey: fact.sourceKey })}${fact.playbook ? ` as ${fact.playbook}` : ''}`;

      return {
        category: 'report',
        icon: 'issues',
        text: fact.from === null ? `Asked to move this work to ${target}` : `Moved this work from ${key(adhocIdentity(fact.from.sourceKey, fact.from.repoRoot))} to ${target}`,
        says: ['*'],
      };
    }
  }
}
