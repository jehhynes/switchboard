import { awaitsRecheck } from '../list/group.js';
import type { DoneCheck, Session, WorkItem } from '../model.js';
import { block } from './observation.js';
import type { SessionStep } from './observation.js';

/**
 * The server's recheck of a done report whose first read still listed the ticket as assigned (PRD R10). `attempt` is the session's done check
 * when the server scheduled the read, so a check of a superseded report changes nothing.
 */
export type DoneCheckedEvent = { type: 'done-checked'; sessionId: string; attempt: number; assigned: boolean };

export const DONE_STILL_ASSIGNED = 'The session reported done, but the ticket is still assigned to you.';

export interface DoneCheckedRecords {
  session: Session | null;
  /** The session's work item when the session is its latest and it is not done. */
  item: WorkItem | null;
  check: DoneCheck | null;
}

/**
 * Settles a done report the first read could not confirm: blocked when the ticket is still assigned, else done (PRD R10). A resume, an approval
 * report or a later done report replaced the attempt, or the status changed, when the check is not the event's or no longer waits.
 */
export function doneChecked({ session, item, check }: DoneCheckedRecords, event: DoneCheckedEvent): SessionStep[] {
  if (session === null || item === null || check?.attempt !== event.attempt || !awaitsRecheck(item, session, check)) {
    return [];
  }

  return [{ type: 'end-done-check', sessionId: session.id }, event.assigned ? block(item, DONE_STILL_ASSIGNED) : { type: 'work', item, step: { type: 'reported-done' } }];
}
