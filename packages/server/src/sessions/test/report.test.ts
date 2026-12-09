import { reportTools, reportUsage } from '@switchboard/domain/reports/reports';
import type { ReportTool } from '@switchboard/domain/reports/reports';
import { describe, expect, it } from 'vitest';
import { parseReport } from '@switchboard/shared/routes/controlRoutes';
import { historyView } from '../../read-model/history.js';
import { reportBody } from '../report.js';
import { useServicesHome, T0, issue, setup } from '../../test/servicesFixtures.js';
import { HISTORY_PROVIDERS } from '../../test/viewFixtures.js';
import { BUILT_IN_KEY_LABELS } from '../../test/sourcePlugins.js';

useServicesHome();

/** A report no built-in code knows: its descriptor alone parses it, offers it, checks it, applies it and words it in History. */
const ACME: ReportTool = {
  args: [{ key: 'note', flag: 'note', meta: 'text', type: 'trimmed', kept: true }],
  offer: 'always',
  contract: '- {{report}} acme {{session.id}} --note <text>, when acme asks for a note.',
  check: async (input) => (input['note'] === 'Nope' ? { refused: 'acme refuses Nope.' } : { input }),
  reads: ['ticketId'],
  apply: ({ ticketId }, input, now) => ({ changes: { link: { ticketId, label: String(input['note']), target: 'https://example.com/note', reportedAt: now, mentioned: false } } }),
  history: (detail) => ({ icon: 'note', text: `Noted ${String(detail['note'])} for ${String(detail['kind'])}`, says: ['*'] }),
};

function withAcme() {
  const tools = reportTools();

  tools.add('acme', ACME);
  return tools;
}

describe('the built-in report tools', () => {
  it('take the report forms the server and the CLI took before the registry', () => {
    expect(parseReport({ sessionId: 's1', kind: 'approval', prompt: ' ' }, reportTools())).toMatchObject({ prompt: ' ' });
    expect(parseReport({ sessionId: 's1', kind: 'worktree', path: 'wt/1' }, reportTools())).toEqual({ sessionId: 's1', kind: 'worktree', path: 'wt/1' });
    expect(reportBody(['approval', 's1', '--prompt', '/publish', '--summary'])).toEqual({ sessionId: 's1', kind: 'approval', prompt: '/publish', summary: null, report: null });
    expect(reportBody(['approval', 's1', '--prompt', ' '])).toMatchObject({ prompt: ' ' });
    expect(parseReport({ sessionId: 's1', kind: 'link', label: 'PR', target: 'https://example.com/a b' }, reportTools())).toBeNull();
  });
});

describe('a report tool added by registration alone (architecture.md § Session reports)', () => {
  it('is parsed by the CLI and the server, and listed in the usage text, only once it is registered', () => {
    const tools = withAcme();
    const body = reportBody(['acme', 's1', '--note', ' Ready '], null, tools);

    expect(body).toEqual({ sessionId: 's1', kind: 'acme', note: 'Ready' });
    expect(parseReport(body, tools)).toEqual({ sessionId: 's1', kind: 'acme', note: 'Ready' });
    expect(reportBody(['acme', 's1', '--note'], null, tools)).toBeNull();
    expect(parseReport({ sessionId: 's1', kind: 'acme', note: ' ' }, tools)).toBeNull();
    expect(reportUsage(tools)).toContain('  report acme <sessionId> --note <text>\n');

    expect(reportBody(['acme', 's1', '--note', 'Ready'])).toBeNull();
    expect(parseReport({ sessionId: 's1', kind: 'acme', note: 'Ready' }, reportTools())).toBeNull();
  });

  it("is offered in a session's contract, checked, applied and shown in History", async () => {
    const tools = withAcme();
    const { store, source, services, activity } = setup(undefined, undefined, undefined, undefined, undefined, { reports: tools });
    source.result = { tickets: [issue('8')] };
    await services.sources.poll('github');
    await activity.settled();

    expect(store.sessions.session('s1')?.reports).toContain('acme');
    expect(services.reports.contract(store.sessions.session('s1')!.nativeSessionId!, 'compact')).toContain('report acme s1 --note <text>, when acme asks for a note.');

    expect(await services.reports.report({ sessionId: 's1', kind: 'acme', note: 'Nope' })).toEqual({ refused: 'acme refuses Nope.' });
    expect(await services.reports.report({ sessionId: 's1', kind: 'acme', note: 'Ready' })).toEqual({ refused: null });
    expect(store.work.linksFor(1)).toMatchObject([{ label: 'Ready', target: 'https://example.com/note' }]);

    const entries = historyView(store.ticketHistory(1)!, T0, HISTORY_PROVIDERS, BUILT_IN_KEY_LABELS, tools).sections.flatMap((section) => section.entries);

    // Both reports came at T0, so History may list them in either order.
    expect(entries.filter((entry) => entry.category === 'report').map((entry) => [entry.text, entry.refused, entry.lines]).sort()).toEqual([
      ['Noted Nope for acme', 'acme refuses Nope.', []],
      ['Noted Ready for acme', null, []],
    ]);
  });
});
