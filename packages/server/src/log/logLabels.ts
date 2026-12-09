/** `session <id>` in a log line, for a server session ID (eight hex digits) not labelled yet. */
const SESSION = /\bsession ([0-9a-f]{8})\b(?! \(work item)/g;

/** The work item of a stored session, by its ID; null for a session the store does not hold. */
export function workItemOfSession(sessions: { session(id: string): { workItemId: number } | null }): (sessionId: string) => number | null {
  return (sessionId) => sessions.session(sessionId)?.workItemId ?? null;
}

/**
 * Adds the work item to each session a log line names (architecture.md § Web page, Server log lines): `session bfd12580 (work item 123)`. Titles stay out of
 * the log, since they can carry ticket or customer text and the log is readable from a paired device.
 */
export function labelSessions(line: string, workItemOf: (sessionId: string) => number | null): string {
  return line.replace(SESSION, (whole, id: string) => {
    let workItem: number | null = null;
    try {
      workItem = workItemOf(id);
    } catch {
      // A closed store must not stop a log line.
    }
    return workItem === null ? whole : `${whole} (work item ${workItem})`;
  });
}
