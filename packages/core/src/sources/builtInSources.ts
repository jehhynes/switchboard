// Switchboard's built-in sources (PRD R3, R6, R82): the ad-hoc source, whose tickets prompts, task reports, registered sessions and New
// session make, and schedules, with one ticket per schedule. Neither polls or is configured under `sources`. Their names are stored as a
// ticket's source and show in its key, its workspace file's name and `{{ticket.source}}`, so they never change; only this module names them.

/** The ad-hoc source's name. */
export const ADHOC_SOURCE = 'adhoc';
/** The schedules' source name; a schedule ticket's key is the schedule's name (PRD R82). */
export const SCHEDULE_SOURCE = 'schedule';

/** What shared code asks of a built-in source, which declares it rather than shared code testing its name. */
export interface BuiltInSource {
  name: string;
  /**
   * How settings.json's `sources.<name>` takes it: refused with the reason, or as the ad-hoc repo root alone, a literal folder with no kind,
   * kept apart from the configured sources (PRD R3).
   */
  sourcesEntry: { refused: string } | 'adhoc-root';
  /** Whether its tickets are keyed by their folder's name and number, such as `app 3`, rather than by their source and key (PRD R27). */
  folderKeys: boolean;
  /** Whether its work items without a playbook are labelled by how they were made: a prompt, a task, a registered or standalone session (PRD R6, R68, R81, R122). */
  originLabels: boolean;
  /** Whether a standalone session's ticket takes its title from the session's conversation (PRD R122). */
  conversationTitles: boolean;
  /** Whether a ticket report can move its work item to a source's ticket (PRD R83). */
  movesToTicket: boolean;
  /** What Delete says makes the ticket's next work item, or null when nothing does (PRD R120). */
  nextWorkItem: string | null;
  /** Whether its tickets' work items are runs that settings' schedules make, which repeat by design (PRD R82). */
  scheduledRuns: boolean;
  /** Whether its work items keep the playbook they were made with, so Start offers no other (PRD R35). */
  fixedPlaybook: boolean;
}

const BUILT_IN: readonly BuiltInSource[] = [
  { name: ADHOC_SOURCE, sourcesEntry: 'adhoc-root', folderKeys: true, originLabels: true, conversationTitles: true, movesToTicket: true, nextWorkItem: null, scheduledRuns: false, fixedPlaybook: false },
  {
    name: SCHEDULE_SOURCE,
    sourcesEntry: { refused: 'schedules are set under schedules.' },
    folderKeys: false,
    originLabels: false,
    conversationTitles: false,
    movesToTicket: false,
    nextWorkItem: 'Its schedule makes the next work item at its next time or Run now.',
    scheduledRuns: true,
    fixedPlaybook: true,
  },
];
const BY_NAME = new Map(BUILT_IN.map((source) => [source.name, source]));

/** The built-in sources' names, which no configured source or repository label may take (PRD R3, R44). */
export const BUILT_IN_SOURCES: readonly string[] = BUILT_IN.map((source) => source.name);

/** The built-in source named `source`, or null for a configured one. */
export function builtInSource(source: string): BuiltInSource | null {
  return BY_NAME.get(source) ?? null;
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
  if (builtInSource(ticket.source)?.folderKeys !== true || !ticket.repoRoot) {
    return null;
  }

  const folder = ticket.repoRoot.replace(/[\\/]+$/, '').split(/[\\/]/).at(-1) || ticket.repoRoot;

  return `${folder} ${ticket.sourceKey}`;
}
