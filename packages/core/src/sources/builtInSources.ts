// Switchboard's built-in sources (PRD R3, R6, R82): the ad-hoc source, whose tickets prompts, task reports, registered sessions and New
// session make, and schedules, with one ticket per schedule. Neither polls or is configured under `sources`. Their names are stored as a
// ticket's source and show in its key, its workspace file's name and `{{ticket.source}}`, so they never change; only this module names them.

/** The ad-hoc source's name. */
export const ADHOC_SOURCE = 'adhoc';
/** The schedules' source name; a schedule ticket's key is the schedule's name (PRD R82). */
export const SCHEDULE_SOURCE = 'schedule';

/** The built-in sources' names, which no configured source or repository label may take (PRD R3, R44). */
export const BUILT_IN_SOURCES: readonly string[] = [ADHOC_SOURCE, SCHEDULE_SOURCE];

/** Whether `source` is the ad-hoc source, whose tickets hold prompts, tasks, registered and standalone sessions (PRD R6, R68, R81, R122). */
export function isAdhocSource(source: string): boolean {
  return source === ADHOC_SOURCE;
}

/** Whether `source` is the schedules' source (PRD R82). */
export function isScheduleSource(source: string): boolean {
  return source === SCHEDULE_SOURCE;
}

/** The ad-hoc ticket with key `sourceKey`, as History and a workspace file name it after a ticket report moved its work away (PRD R83). */
export function adhocIdentity(sourceKey: string, repoRoot = ''): { source: string; sourceKey: string; repoRoot: string } {
  return { source: ADHOC_SOURCE, sourceKey, repoRoot };
}

/** The schedule's ticket's source and key (PRD R82). */
export function scheduleIdentity(name: string): { source: string; sourceKey: string } {
  return { source: SCHEDULE_SOURCE, sourceKey: name };
}

/** An ad-hoc ticket's key as rows and History show it: its folder's name and number, such as `app 3`; null for another ticket or one with no folder. */
export function folderKey(ticket: { source: string; sourceKey: string; repoRoot?: string }): string | null {
  if (!isAdhocSource(ticket.source) || !ticket.repoRoot) {
    return null;
  }

  const folder = ticket.repoRoot.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1) || ticket.repoRoot;

  return `${folder} ${ticket.sourceKey}`;
}
