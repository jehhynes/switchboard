import { describe, expect, it } from 'vitest';
import { registry } from '@switchboard/shared/registry';
import { reportTools } from '@switchboard/domain/reports/reports';
import type { FlowEvent } from '@switchboard/core/transitions/flow';
import type { PolledTicket } from '@switchboard/domain/contract/source';
import type { ProviderKind, SessionOps } from '@switchboard/domain/contract/provider';
import type { Session, Ticket, WorkItem } from '@switchboard/domain/model';
import { REPORT_CHECK_MS } from '../../sources/service.js';
import { RECHECK_MS, ReportService } from '../reportService.js';
import type { ReportServiceDeps } from '../reportService.js';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));

  return { promise, resolve };
}

/**
 * The report service over one task session s1 of work item 1 on GitHub ticket #5, built from its declared ports alone: `ops` is what the
 * session's provider authorizes, `reads` answers each read of the ticket's source in turn, and `sleep` resolves a wait of REPORT_CHECK_MS or
 * RECHECK_MS only when the test releases it.
 */
function reporting(ops: SessionOps = {}) {
  const session = { id: 's1', workItemId: 1, kind: 'task', provider: 'acme', outcome: null, state: 'running', reports: ['done'] } as unknown as Session;
  const item = { id: 1, ticketId: 1, status: 'running' } as WorkItem;
  const ticket = { id: 1, source: 'github', sourceKey: '5', ref: '#5' } as Ticket;
  const sent: FlowEvent[] = [];
  const refused: Array<{ event: FlowEvent; message: string }> = [];
  const logs: string[] = [];
  const reads: Array<Promise<PolledTicket[] | null>> = [];
  const waits = { [REPORT_CHECK_MS]: deferred<void>(), [RECHECK_MS]: deferred<void>() };
  const checks: Array<{ sessionId: string; attempt: number }> = [];
  const gitCalls: string[][] = [];
  const providers = registry<ProviderKind>();

  providers.add('acme', { session: () => ops, instructions: {} } as unknown as ProviderKind);
  const deps: ReportServiceDeps = {
    sessions: { session: (id) => (id === session.id ? session : null), sessionByNativeId: () => null, sessionsFor: () => [session], doneChecks: () => checks },
    work: { workItem: (id) => (id === item.id ? item : null), ticket: (id) => (id === ticket.id ? ticket : null) },
    reports: reportTools(),
    providers,
    sources: {
      source: (name) => (name === 'github' ? ({} as never) : undefined),
      read: () => reads.shift() ?? Promise.resolve(null),
      withAssignment: async () => ({ error: 'unused' }),
    },
    starts: { unsettled: () => false, reconcile: async () => [] },
    git: async (args) => (gitCalls.push(args), { code: 1, stdout: '', stderr: 'not a worktree' }) as never,
    nodePath: () => 'node',
    switchboardFolder: 'C:\\Users\\ada\\.switchboard',
    send: (event) => {
      sent.push(event);

      // A done report the first read found assigned leaves a pending check, as the flow records it.
      if (event.type === 'report' && event.report['kind'] === 'done' && event.report['assigned'] === true) {
        session.outcome = 'done';
        checks.push({ sessionId: 's1', attempt: 7 });
      }

      return { actions: [], refused: null };
    },
    refuse: (event, message) => refused.push({ event, message }),
    stopped: () => false,
    sleep: (ms) => waits[ms as keyof typeof waits]?.promise ?? new Promise(() => {}),
    log: (line) => logs.push(line),
  };

  return { service: new ReportService(deps), sent, refused, logs, reads, waits, gitCalls };
}

const assigned = (yes: boolean): PolledTicket[] => [{ sourceKey: '5', assigned: yes } as PolledTicket];

describe('session reports (PRD R10, R23)', () => {
  it('refuses a report its provider does not authorize for the caller before its check reads git, recording only the fields History keeps', async () => {
    const r = reporting({ authorizeReport: (environment) => (environment['AGENT'] === 'other' ? 'This copy of the session may not report.' : null) });

    expect(await r.service.report({ sessionId: 's1', kind: 'worktree', path: 'D:/git/widgets-5' }, { AGENT: 'other' })).toEqual({ refused: 'This copy of the session may not report.' });
    expect(await r.service.report({ sessionId: 's1', kind: 'approval', prompt: 'Ship it to production' }, { AGENT: 'other' })).toEqual({ refused: 'This copy of the session may not report.' });
    expect(r.gitCalls).toEqual([]);
    expect(r.refused).toEqual([
      { event: { type: 'report', sessionId: 's1', report: { kind: 'worktree', path: 'D:/git/widgets-5' } }, message: 'This copy of the session may not report.' },
      { event: { type: 'report', sessionId: 's1', report: { kind: 'approval' } }, message: 'This copy of the session may not report.' },
    ]);
    expect(r.sent).toEqual([]);
  });

  it('refuses a worktree report naming a folder git does not list, after the caller passes', async () => {
    const r = reporting({ authorizeReport: () => null });

    expect(await r.service.report({ sessionId: 's1', kind: 'worktree', path: 'D:/git/widgets-5' })).toEqual({ refused: 'D:/git/widgets-5 is not a git worktree.' });
    expect(r.gitCalls.length).toBeGreaterThan(0);
    expect(r.sent).toEqual([]);
  });

  it('reads the source again after a done report it found assigned, and sends what the second read finds', async () => {
    const r = reporting();

    r.reads.push(Promise.resolve(assigned(true)), Promise.resolve(assigned(false)));
    expect(await r.service.report({ sessionId: 's1', kind: 'done' })).toEqual({ refused: null });
    expect(r.sent).toEqual([{ type: 'report', sessionId: 's1', report: { kind: 'done', assigned: true } }]);

    r.waits[RECHECK_MS].resolve();
    await new Promise((resolve) => setImmediate(resolve));
    expect(r.sent.at(-1)).toEqual({ type: 'done-checked', sessionId: 's1', attempt: 7, assigned: false });
  });

  it('accepts a done report when the source takes longer than REPORT_CHECK_MS to answer, and logs it', async () => {
    const r = reporting();

    r.reads.push(new Promise(() => {}));
    r.waits[REPORT_CHECK_MS].resolve();
    expect(await r.service.report({ sessionId: 's1', kind: 'done' })).toEqual({ refused: null });
    expect(r.sent).toEqual([{ type: 'report', sessionId: 's1', report: { kind: 'done', assigned: false } }]);
    expect(r.logs).toEqual([`session s1: accepted its done report for #5 without checking github, which took over ${REPORT_CHECK_MS / 1000} s to answer`]);
  });

  it('names the report command with the Node.js the settings give and the Switchboard folder in forward slashes', () => {
    expect(reporting().service.reportCommand()).toBe('node "C:/Users/ada/.switchboard/server.js" report');
  });
});
