import type { ProviderKind } from '@switchboard/domain/contract/provider';
import type { ReportTool } from '@switchboard/domain/reports/reports';
import type { SessionQueries } from '@switchboard/core/db/sessions';
import type { Registry } from '@switchboard/shared/registry';
import type { Activity } from '../activity.js';
import { claimRoute, CONTRACT, reportRoute } from '@switchboard/shared/routes/controlRoutes';
import { handleRoute } from '../routes/routeHandler.js';
import type { RouteHandler, RouteReply } from '../routes/routeHandler.js';
import type { ReportService } from './reportService.js';
import { sessionOpsOf } from './sessionOps.js';

/** What a session report or claim is, as a restart onto a new build names it while it waits. */
const REPORTING = 'a session report is being handled';

export interface ReportRoutesDeps {
  reports: Pick<ReportService, 'report' | 'refuse' | 'contract' | 'claim'>;
  tools: Registry<ReportTool>;
  activity: Pick<Activity, 'run'>;
  sessions: Pick<SessionQueries, 'sessionByNativeId'>;
  providers: Pick<Registry<Pick<ProviderKind, 'session'>>, 'get'>;
}

/**
 * Sessions' reports, the contract hook and the claim command on the control port (PRD R23, R85), each refused while the server pauses for a
 * restart; a report the server cannot read is recorded refused for the session it names.
 */
export function reportRoutes({ reports, tools, activity, sessions, providers }: ReportRoutesDeps): RouteHandler[] {
  return [
    handleRoute(
      reportRoute(tools),
      async ({ report, environment }) => {
        const { refused } = await activity.run(REPORTING, () => reports.report(report, environment));

        return refused === null ? { status: 200, body: { recorded: true as const } } : { status: 409, body: { error: refused } };
      },
      (body, error) => {
        const fields = typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};

        if (typeof fields['sessionId'] === 'string') reports.refuse(fields['sessionId'], fields, error);
      },
    ),
    handleRoute(CONTRACT, async ({ nativeSessionId, source = 'compact' }) => {
      const contract = reports.contract(nativeSessionId, source);

      // A Codex client resumed an ended app-server thread (PRD R107).
      if (source === 'resume') {
        const session = sessions.sessionByNativeId(nativeSessionId);

        if (session !== null) {
          sessionOpsOf(providers, session).resumedElsewhere?.();
        }
      }

      return contract === null ? { status: 404, body: { error: 'No contract is available for this session ID.' } } : { status: 200, body: { contract } };
    }),
    handleRoute(claimRoute(tools), async (report) => refusedOr(await activity.run(REPORTING, () => reports.claim(report.sessionId, report['url'] as string, report['releaseKey'] as string | null, report.environment)))),
  ];
}

/** A report command's answer: its result, or 409 with the refusal. */
function refusedOr<O extends object>(result: O | { refused: string }): RouteReply<O> {
  return 'refused' in result ? { status: 409, body: { error: result.refused } } : { status: 200, body: result };
}
