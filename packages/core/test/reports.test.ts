import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { contractLines, playbookOptions, reportInput, reportTools, reportUsage, usageLine } from '../src/reports.js';
import type { ReportRecords, ReportTool } from '../src/reports.js';
import { sessionContract } from '../src/template.js';
import { Harness, issue, playbooks } from './flowHarness.js';

const fixture = <T>(name: string): T => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')) as T;

const tools = reportTools();

/** The built-in transitions, which the registry holds. */
function transition(kind: string): NonNullable<ReportTool['apply']> {
  return tools.get(kind)!.apply!;
}

const RECORDS: ReportRecords = { session: { id: 's1' }, ticketId: 7, latest: { id: 3 } };
const SUPERSEDED: ReportRecords = { ...RECORDS, latest: null };

describe('the report tools (target-architecture.md § 5.4)', () => {
  it('give every contract the hub wrote before the registry, byte for byte', () => {
    const contracts = fixture<{ provider: 'claude' | 'codex'; reports: string[]; contract: string }[]>('contracts.json');

    expect(contracts.length).toBeGreaterThan(60);
    const harness = new Harness();

    for (const { provider, reports, contract } of contracts) {
      expect(sessionContract('s-1', 'node "C:/h/hub.js" report', reports, harness.instructions(provider)!.ask, tools)).toBe(contract);
    }
  });

  it('give the usage text the CLI printed before the registry, and the lines of the ticket and handled commands', () => {
    const usage = fixture<{ all: string; handled: string; ticket: string }>('reportUsage.json');

    expect(reportUsage(tools)).toBe(usage.all);
    expect(`Usage: ${usageLine('handled', tools.get('handled')!)}\n`).toBe(usage.handled);
    expect(`Usage: ${usageLine('ticket', tools.get('ticket')!)}\n`).toBe(usage.ticket);
  });

  it("list a playbook's report options in the editor's order", () => {
    expect(playbookOptions(tools).map((option) => option.kind)).toEqual(['done', 'approval', 'worktree', 'playbook', 'paste']);
  });

  it('set a stage as the latest session state, and change nothing for a blank stage or a superseded session (PRD R45, R98)', () => {
    expect(transition('stage')(RECORDS, { stage: ' Fixing tests ' }, 1000)).toEqual({
      changes: { state: { id: 'stage-s1-1000', sessionId: 's1', workItemId: 3, replyId: null, at: 1000, headline: 'Fixing tests', body: null } },
    });
    expect(transition('stage')(RECORDS, { stage: '  ' }, 1000)).toEqual({ changes: {} });
    expect(transition('stage')(SUPERSEDED, { stage: 'Fixing tests' }, 1000)).toEqual({ changes: {} });
  });

  it("link a worktree and a link to the session's ticket, also from a superseded session (PRD R21, R52)", () => {
    expect(transition('worktree')(SUPERSEDED, { path: 'D:/wt/1', branch: 'fix-1' }, 1000)).toEqual({ changes: { worktree: { ticketId: 7, path: 'D:/wt/1', branch: 'fix-1', linkedBy: 'report' } } });
    expect(transition('link')(SUPERSEDED, { label: 'PR', target: 'https://example.com/pull/2' }, 1000)).toEqual({
      changes: { link: { ticketId: 7, label: 'PR', target: 'https://example.com/pull/2', reportedAt: 1000, mentioned: false } },
    });
  });

  it("put a paste on the session's work item, and not from a superseded session (PRD R60)", () => {
    expect(transition('paste')(RECORDS, { label: 'Reply', file: 'D:/case/reply.md' }, 1000)).toEqual({ changes: { paste: { workItemId: 3, label: 'Reply', file: 'D:/case/reply.md', reportedAt: 1000 } } });
    expect(transition('paste')(SUPERSEDED, { label: 'Reply', file: 'D:/case/reply.md' }, 1000)).toEqual({ changes: {} });
  });

  it("refuse a worktree that git does not list and a link the ticket's source refuses, and complete a done report with the second read", async () => {
    const read = { worktree: async (path: string) => (path === 'D:/wt/1' ? { path: 'D:/wt/1', branch: 'fix-1' } : null), linkRefusal: async () => 'Not this repository.', stillAssigned: async () => true };

    expect(await tools.get('worktree')!.check!({ path: 'D:/wt/1' }, 's1', read)).toEqual({ input: { path: 'D:/wt/1', branch: 'fix-1' } });
    expect(await tools.get('worktree')!.check!({ path: 'D:/other' }, 's1', read)).toEqual({ refused: 'D:/other is not a git worktree.' });
    expect(await tools.get('link')!.check!({ label: 'PR', target: 'https://example.com/pull/2' }, 's1', read)).toEqual({ refused: 'Not this repository.' });
    expect(await tools.get('done')!.check!({}, 's1', read)).toEqual({ input: { assigned: true } });
  });
});

describe('a report tool added by registration alone', () => {
  const ACME: ReportTool = {
    args: [{ key: 'note', flag: 'note', meta: 'text', type: 'trimmed', kept: true }],
    offer: 'always',
    usage: true,
    contract: '- {{report}} acme {{session.id}} --note <text>, when acme asks for a note.',
    reads: ['ticketId'],
    apply: ({ ticketId }, input, now) => ({ changes: { link: { ticketId, label: String(input['note']), target: 'https://example.com/note', reportedAt: now, mentioned: false } } }),
    history: (detail) => ({ icon: 'note', text: `Noted ${String(detail['note'])}` }),
  };

  it('parses, shows in the usage text and in the contract of a session started after it', () => {
    const h = new Harness({ playbooks: playbooks(undefined, { 'dev:finish': { description: 'Finish it', reports: ['done'], template: 'Finish it.' } }) });

    h.reports.add('acme', ACME);

    expect(reportInput(ACME, { note: ' Ready ' }, 'linux')).toEqual({ note: 'Ready' });
    expect(reportInput(ACME, { note: ' ' }, 'linux')).toBeNull();
    expect(reportUsage(h.reports)).toContain('  report acme <sessionId> --note <text>\n');
    expect(contractLines(h.reports, ['acme'])).toContain(ACME.contract);

    const [triage] = h.poll(issue('1'));
    h.triaged(triage, 'dev:finish');
    const [start] = h.act({ type: 'start', workItemId: 1 });

    expect(start).toMatchObject({ type: 'start-session', contract: expect.stringContaining('/hub.js" report acme s1 --note <text>, when acme asks for a note.\n') });
  });

  it('applies its transition and records the report in History; a session that started before it was registered is refused', () => {
    const h = new Harness({ playbooks: playbooks(undefined, { 'dev:finish': { description: 'Finish it', reports: ['done'], template: 'Finish it.' } }) });
    const [first] = h.poll(issue('1'));
    h.triaged(first, 'dev:finish');
    const before = h.started(h.act({ type: 'start', workItemId: 1 })[0]);

    h.reports.add('acme', ACME);

    expect(h.report(before, { kind: 'acme', note: 'Ready' }).refused).toBe("This session's report contract does not offer the acme report.");

    const [second] = h.poll(issue('1'), issue('2'));
    h.triaged(second, 'dev:finish');
    const session = h.started(h.act({ type: 'start', workItemId: 2 })[0]);

    // A prompt is never kept in History (PRD R59).
    expect(h.report(session, { kind: 'acme', note: 'Ready', prompt: 'Not kept.' } as never).refused).toBeNull();
    expect(h.store.linksFor(2)).toMatchObject([{ label: 'Ready', target: 'https://example.com/note' }]);
    expect(h.store.ticketHistory(2)!.events.filter((event) => event.type === 'report')).toEqual([
      expect.objectContaining({ actor: 'session', sessionId: session, detail: { kind: 'acme', note: 'Ready' }, fact: { type: 'report', report: { kind: 'acme', note: 'Ready' } } }),
    ]);
  });
});
