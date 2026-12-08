import type { FlowEvent, FlowResult } from '@switchboard/core/transitions/flow';
import type { WorkQueries } from '@switchboard/core/db/work';
import type { HookInstalls } from '../sessions/hookInstalls.js';
import type { ReportService } from '../sessions/reportService.js';
import type { Roster } from '../sessions/roster.js';
import type { SessionStarts } from '../sessions/sessionStarts.js';

export interface StartupDeps {
  hooks: Pick<HookInstalls, 'startup'>;
  work: Pick<WorkQueries, 'runningTriages'>;
  starts: Pick<SessionStarts, 'startup'>;
  send(event: FlowEvent): FlowResult;
  roster: Pick<Roster, 'read'>;
  reports: Pick<ReportService, 'recheckDoneReports'>;
}

/** Startup reconciliation (PRD R43): checks the hooks, retries the triage and identifies the starts a stopped server left, then reads the roster. */
export async function recoverOnStartup({ hooks, work, starts, send, roster, reports }: StartupDeps): Promise<void> {
  await hooks.startup();

  // Each read before any startup event schedules work, so neither takes this server's own triage or start for one a stopped server left.
  const abandoned = work.runningTriages();

  await starts.startup();
  for (const triage of abandoned) send({ type: 'triage-cancelled', triageId: triage.id });
  // Runs the flow once, so work that waits for a free slot starts now, not at the first minute timer.
  send({ type: 'tick' });

  await roster.read();

  reports.recheckDoneReports();
}
