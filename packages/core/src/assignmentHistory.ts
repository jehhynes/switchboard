import type { HistoryLine } from './historyLine.js';

// The facts the assignment transitions (`assignment.ts`) record and their History entries, kept apart from the transitions so History's
// formatters import no settings or flow code.

/** What an assignment transition records in History (PRD R59). */
export type AssignmentFact =
  /** `playbook`: the operator's choice in place of triage's (PRD R35); `guidance`: the operator's guidance (PRD R77). */
  | { type: 'picked'; playbook: string | null; guidance: string | null }
  | { type: 'pool-retriaged' }
  /** Handled assignments the poll ended (PRD R85). */
  | { type: 'handled-released'; released: { ticketId: number; reason: 'unassigned' | 'reassigned' }[] };

/** An assignment fact's History entry on the ticket `ticketId`, or null when the fact does not name it. */
export function assignmentLine(fact: AssignmentFact, ticketId: number): HistoryLine | null {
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
  }
}
