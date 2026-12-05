import type { FlowEvent, FlowResult, LogLevel, ProviderKind, Registry, ReportReaders, ReportTool, Session, SessionQueries, Ticket, WorkQueries } from '@switchboard/core';
import { awaitsRecheck, keptFields, sessionContract } from '@switchboard/core';
import { reportedWorktree } from '../git/worktrees.js';
import type { Git } from '../git/command.js';
import { REPORT_CHECK_MS } from '../sources/service.js';
import type { SourcesService } from '../sources/service.js';
import type { ReportBody } from './report.js';
import type { SessionStarts } from './sessionStarts.js';
import { sessionOpsOf } from './sessionOps.js';

/** When the source is read again after a done report it lists as assigned; GitHub issue search lags an unassignment by seconds (mechanics M34). */
export const RECHECK_MS = 30_000;

/** What the session reports, the ticket and claim commands and the contract hook reach. */
export interface ReportServiceDeps {
  sessions: Pick<SessionQueries, 'session' | 'sessionByNativeId' | 'sessionsFor' | 'doneChecks'>;
  work: Pick<WorkQueries, 'workItem' | 'ticket'>;
  /** The report tools: the reports the server takes, their checks and transitions (PRD R23). */
  reports: Registry<ReportTool>;
  providers: Pick<Registry<Pick<ProviderKind, 'instructions' | 'restore' | 'session'>>, 'get'>;
  sources: Pick<SourcesService, 'source' | 'read' | 'ticketAt' | 'withAssignment'>;
  starts: Pick<SessionStarts, 'unsettled' | 'reconcile'>;
  git: Git;
  /** Read each time, so a change to `sessions.nodePath` applies to the next contract. */
  nodePath(): string;
  switchboardFolder: string;
  send(event: FlowEvent): FlowResult;
  /** Records an event the server refused before the flow saw it. */
  refuse(event: FlowEvent, message: string): void;
  /** Whether the server stopped, so a second read after a done report reads no source. */
  stopped(): boolean;
  sleep(ms: number): Promise<void>;
  log(line: string, level?: LogLevel): void;
}

/** Session reports, the ticket and claim commands, and the contract a session's hook gets again (PRD R10, R23, R52, R83, R85). */
export class ReportService {
  /** Attempt tokens of the done reports with a second read scheduled, so a startup scan and a report do not schedule two. */
  private readonly rechecks = new Set<number>();

  constructor(private readonly deps: ReportServiceDeps) {}

  /**
   * Logs a report the server refused before the flow saw it, such as a bad request or a worktree report naming no git worktree (PRD R59).
   * Only the report's kind and its short text fields are kept: never a prompt.
   */
  refuse(sessionId: string, fields: Record<string, unknown>, message: string): void {
    const kept = Object.fromEntries(keptFields(this.deps.reports).filter((key) => typeof fields[key] === 'string').map((key) => [key, fields[key]]));

    this.deps.refuse({ type: 'report', sessionId, report: kept } as unknown as FlowEvent, message);
  }

  /** The report command prefix sessions run (architecture.md § Session reports). */
  reportCommand(): string {
    return `${this.deps.nodePath()} "${this.deps.switchboardFolder.replaceAll('\\', '/')}/server.js" report`;
  }

  /** The session's report contract, closed by its provider's paragraph on how to ask the operator. */
  sessionContract(session: Session): string {
    return sessionContract(session.id, this.reportCommand(), session.reports, this.deps.providers.get(session.provider)?.instructions.ask ?? null, this.deps.reports);
  }

  /**
   * What the session-start hook gives the session with this native ID again after a compaction or a resume, as its provider says (PRD R23).
   * Null for none, and for an ID no session has.
   */
  contract(nativeSessionId: string, source: 'compact' | 'resume' = 'compact'): string | null {
    const session = this.deps.sessions.sessionByNativeId(nativeSessionId);
    const restored = session === null ? null : (this.deps.providers.get(session.provider)?.restore(session, source) ?? null);

    if (restored !== null) {
      this.deps.log(`session ${restored.session.id}: ${source === 'resume' ? "resumed; the session hook supplied Switchboard's conversation rules" : 'context compacted; the session hook supplied the report instructions again'}`, 'debug');
    }

    return restored?.text ?? null;
  }

  /**
   * A ticket report (PRD R83): moves the session's ad-hoc work item onto the ticket at `url`, which an enabled source reads, and answers the
   * work item's key and the session's report contract, again for a retry. A lookup that fails or takes longer than REPORT_CHECK_MS refuses,
   * because the move needs the ticket's title and state.
   */
  async ticket(sessionId: string, url: string, playbook: string | null, environment: Readonly<Record<string, string>> = {}): Promise<{ key: string; contract: string } | { refused: string }> {
    const refuse = (refused: string) => {
      this.refuse(sessionId, { kind: 'ticket', url, playbook }, refused);

      return { refused };
    };
    const early = this.callerRefused(sessionId, environment);

    if (early !== null) {
      return refuse(early);
    }

    if (this.deps.sessions.session(sessionId) === null) {
      return refuse(`Unknown session ${sessionId}.`);
    }

    const found = await this.deps.sources.ticketAt(url);

    if ('error' in found) {
      return refuse(found.error);
    }

    const ticket = found.ticket;
    const later = this.callerRefused(sessionId, environment);

    if (later !== null) {
      return refuse(later);
    }

    // A source turned off or reconfigured during the lookup may no longer read the repository the ticket came from.
    if (this.deps.sources.source(found.source) !== found.reader) {
      return refuse(`The ${found.source} source changed during the lookup. Send the report again.`);
    }

    const { refused } = this.deps.send({ type: 'ticket', sessionId, source: found.source, sourceKey: ticket.sourceKey, ref: ticket.ref, ...(ticket.number === undefined ? {} : { number: ticket.number }), repo: ticket.repo, title: ticket.title, url: ticket.url, playbook });

    if (refused !== null) {
      return { refused };
    }

    return { key: `${found.source} ${ticket.sourceKey}`, contract: this.sessionContract(this.deps.sessions.session(sessionId)!) };
  }

  async claim(sessionId: string, url: string, releaseKey: string | null, environment: Readonly<Record<string, string>> = {}): Promise<{ assignmentKey: string | null } | { refused: string }> {
    const refuse = (refused: string) => {
      this.refuse(sessionId, { kind: 'claim', url, releaseKey }, refused);
      return { refused };
    };
    const result = await this.deps.sources.withAssignment(url, (name, lookup) => {
      const retired = this.callerRefused(sessionId, environment);
      if (retired !== null) return refuse(retired);
      if (releaseKey === null && (!lookup.ticket.open || lookup.assignmentKey === null)) return refuse('Claiming requires an open ticket assigned to the operator.');
      const key = releaseKey ?? lookup.assignmentKey!;
      const { refused } = this.deps.send({ type: 'claim', sessionId, source: name, ...lookup.ticket, url: lookup.ticket.url, key, release: releaseKey !== null, assigned: lookup.assigned });
      return refused === null ? { assignmentKey: releaseKey === null ? key : null } : { refused };
    });
    return 'error' in result ? refuse(result.error) : result.value;
  }

  /**
   * A report from the `report` command, with the caller's variables its session's provider tells the reporting copy by. A worktree must be one
   * `git worktree list` shows in that path.
   */
  async report(body: ReportBody, environment: Readonly<Record<string, string>> = {}): Promise<{ refused: string | null }> {
    const { sessionId, kind, ...given } = body;
    const refuse = (refused: string) => {
      this.refuse(sessionId, { kind, ...given }, refused);

      return { refused };
    };
    // Checked again before the report is applied, because a roster read can continue the session as a fork during the checks.
    const early = this.callerRefused(sessionId, environment);

    if (early !== null) {
      return refuse(early);
    }

    const recovering = this.deps.sessions.session(sessionId);
    if (recovering?.state === 'starting' && this.deps.starts.unsettled(recovering.id)) {
      await this.deps.starts.reconcile([recovering]);
      if (this.deps.sessions.session(recovering.id)?.state === 'starting') {
        return refuse('The session start is still unconfirmed; retry the report after it is identified.');
      }
    }

    const check = this.deps.reports.get(kind)?.check;
    const checked = check === undefined ? { input: given } : await check(given, sessionId, this.readers);

    if ('refused' in checked) {
      return refuse(checked.refused);
    }

    const late = this.callerRefused(sessionId, environment);

    if (late !== null) {
      return refuse(late);
    }

    const refused = this.deps.send({ type: 'report', sessionId, report: { kind, ...checked.input } }).refused;

    // A done report can leave a done check waiting for the second read.
    this.recheckDoneReports();

    return { refused };
  }

  /** Starts the second read of each done report that waits for one, by its pending done check, once per attempt (PRD R10). */
  recheckDoneReports(): void {
    const { sessions, work } = this.deps;

    for (const check of sessions.doneChecks()) {
      const session = sessions.session(check.sessionId)!;
      const item = work.workItem(session.workItemId)!;

      if (sessions.sessionsFor(item.id).at(-1)?.id === session.id && awaitsRecheck(item, session, check) && !this.rechecks.has(check.attempt)) {
        this.rechecks.add(check.attempt);
        void this.recheck(session.id, check.attempt, work.ticket(item.ticketId)!).finally(() => this.rechecks.delete(check.attempt));
      }
    }
  }

  /** Why the caller whose variables `environment` holds may not report for the session: its provider alone judges. */
  private callerRefused(sessionId: string, environment: Readonly<Record<string, string>>): string | null {
    const session = this.deps.sessions.session(sessionId);

    return session === null ? null : (sessionOpsOf(this.deps.providers, session).authorizeReport?.(environment) ?? null);
  }

  /** The reads the report tools' checks use. */
  private get readers(): ReportReaders {
    return { worktree: (path) => reportedWorktree(path, this.deps.git), linkRefusal: (sessionId, target) => this.linkRefusal(sessionId, target), stillAssigned: (sessionId) => this.stillAssigned(sessionId) };
  }

  /** Whether a fresh read of the ticket's source lists it as assigned; false when the read fails, `late` when it takes longer than REPORT_CHECK_MS. */
  private async assigned(ticket: Ticket): Promise<boolean | 'late'> {
    const tickets = await Promise.race([this.deps.sources.read(ticket.source).catch(() => null), this.deps.sleep(REPORT_CHECK_MS).then(() => 'late' as const)]);

    return tickets === 'late' ? tickets : (tickets?.some((entry) => entry.sourceKey === ticket.sourceKey && entry.assigned) ?? false);
  }

  /**
   * Whether a fresh read lists a task session's ticket as assigned when it reports done (PRD R10); if so, `recheck` settles the report. False
   * when the read fails or takes longer than REPORT_CHECK_MS, which keeps the reply inside the report CLI's 10-second timeout.
   */
  private async stillAssigned(sessionId: string): Promise<boolean> {
    const session = this.deps.sessions.session(sessionId);
    const item = session === null ? null : this.deps.work.workItem(session.workItemId);

    if (session?.kind !== 'task' || item === null || item.status === 'done') {
      return false;
    }

    const ticket = this.deps.work.ticket(item.ticketId)!;

    if (this.deps.sources.source(ticket.source) === undefined) {
      return false;
    }

    const assigned = await this.assigned(ticket);

    if (assigned === 'late') {
      this.deps.log(`session ${sessionId}: accepted its done report for ${ticket.ref} without checking ${ticket.source}, which took over ${REPORT_CHECK_MS / 1000} s to answer`, 'warn');
    }

    return assigned === true;
  }

  /**
   * After RECHECK_MS, reads the ticket's source again, behind any read in flight, and sends whether it still lists the ticket as assigned. A
   * failed read, one over REPORT_CHECK_MS or a source turned off accepts the done report; a stop leaves it for the next start.
   */
  private async recheck(sessionId: string, attempt: number, ticket: Ticket): Promise<void> {
    await this.deps.sleep(RECHECK_MS);

    if (this.deps.stopped()) {
      return;
    }

    const assigned = await this.assigned(ticket);

    if (assigned === 'late') {
      this.deps.log(`session ${sessionId}: accepted its done report for ${ticket.ref} without a second check of ${ticket.source}, which took over ${REPORT_CHECK_MS / 1000} s to answer`, 'warn');
    }

    if (!this.deps.stopped()) {
      this.deps.send({ type: 'done-checked', sessionId, attempt, assigned: assigned === true });
    }
  }

  /**
   * Why the ticket's source refuses a link the session reports, or null (PRD R52). A failed check, or one that takes longer than
   * REPORT_CHECK_MS, accepts the link, so a GitHub outage does not block a session.
   */
  private async linkRefusal(sessionId: string, target: string): Promise<string | null> {
    const session = this.deps.sessions.session(sessionId);
    const ticket = session === null ? null : this.deps.work.ticket(this.deps.work.workItem(session.workItemId)!.ticketId)!;
    const source = ticket === null ? undefined : this.deps.sources.source(ticket.source);

    if (ticket === null || source?.checkLink === undefined) {
      return null;
    }

    const check = await Promise.race([source.checkLink(ticket, target).catch(() => ({ error: 'the check failed' })), this.deps.sleep(REPORT_CHECK_MS).then(() => 'late' as const)]);

    if (check === 'late' || 'error' in check) {
      this.deps.log(`link report for ${ticket.ref} accepted unchecked: ${check === 'late' ? `the ${ticket.source} check took over ${REPORT_CHECK_MS / 1000} seconds` : check.error}`, 'warn');
      return null;
    }

    return check.refused;
  }
}
