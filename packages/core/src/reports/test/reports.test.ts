import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { contractLines, playbookOptions, reportInput, reportTool, reportTools, reportUsage, usageLine } from '../reports.js';
import type { ReportRecords, ReportTool } from '../reports.js';
import { applyReport } from '../reportsStore.js';
import type { ReportStore } from '../reportsStore.js';
import type { Session } from '../../model.js';
import { sessionContract } from '../../settings/template.js';
import { Harness, issue, playbooks } from '../../transitions/test/flowHarness.js';

const fixture = <T>(name: string): T => JSON.parse(readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')) as T;

const tools = reportTools();

/** The built-in transitions, which the registry holds. */
function transition(kind: string): NonNullable<ReportTool['apply']> {
  return tools.get(kind)!.apply!;
}

const RECORDS: ReportRecords = {
  session: { id: 's1', workItemId: 3, kind: 'task', state: 'running', released: false, releasing: false, outcome: null },
  ticketId: 7,
  latest: { id: 3, playbook: 'dev:fix', status: 'running', readyAt: null },
  repoRoots: { own: 'D:/acme/app', all: ['D:/acme/app', 'D:/acme/tools'] },
  followUps: [],
  playbooks: new Map([['dev:fix', { kind: 'task' }], ['dev:review-pr', { kind: 'task' }], ['dev:triage', { kind: 'triage' }], ['ops:deploy', { kind: 'task' }]]),
  freshId: 'q1',
  doneCheck: null,
};
const SUPERSEDED: ReportRecords = { ...RECORDS, latest: null };

describe('the report tools (target-architecture.md § 5.4)', () => {
  it('give every contract the server wrote before the registry, byte for byte', () => {
    const contracts = fixture<{ provider: 'claude' | 'codex'; reports: string[]; contract: string }[]>('contracts.json');

    expect(contracts.length).toBeGreaterThan(60);
    const harness = new Harness();

    for (const { provider, reports, contract } of contracts) {
      expect(sessionContract('s-1', 'node "C:/h/server.js" report', reports, harness.instructions(provider)!.ask, tools)).toBe(contract);
    }
  });

  it('give the usage text the CLI printed before the registry with the playbook report added, and the lines of the ticket and handled commands', () => {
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

  it("hand the work item to a task playbook in its namespace, refuse any other, and change nothing for a superseded or setup session (PRD R23)", () => {
    expect(transition('playbook')(RECORDS, { playbook: 'dev:review-pr' }, 1000)).toEqual({ changes: { playbook: { workItemId: 3, playbook: 'dev:review-pr' } } });
    expect(transition('playbook')(RECORDS, { playbook: 'ops:deploy' }, 1000)).toEqual({ refused: 'ops:deploy is not a task playbook in the dev namespace.' });
    expect(transition('playbook')(RECORDS, { playbook: 'dev:triage' }, 1000)).toEqual({ refused: 'dev:triage is not a task playbook in the dev namespace.' });
    expect(transition('playbook')(RECORDS, { playbook: 'dev:missing' }, 1000)).toEqual({ refused: 'dev:missing is not a task playbook in the dev namespace.' });
    expect(transition('playbook')(SUPERSEDED, { playbook: 'ops:deploy' }, 1000)).toEqual({ changes: {} });
    expect(transition('playbook')({ ...RECORDS, session: { ...RECORDS.session, kind: 'setup' } }, { playbook: 'ops:deploy' }, 1000)).toEqual({ changes: {} });
  });

  it("queue a follow-up in the named or the ticket's repo root, once while it is open, and refuse an empty prompt or a repo that is no root (PRD R68)", () => {
    const task = transition('task');

    expect(task(SUPERSEDED, { prompt: '\nFix the flaky test\nIn store.test.ts', repo: null, title: null }, 1000)).toEqual({
      changes: { followUp: { parentId: 3, prompt: '\nFix the flaky test\nIn store.test.ts', title: 'Fix the flaky test', repoRoot: 'D:/acme/app' } },
    });
    expect(task(RECORDS, { prompt: 'Fix it', repo: 'd:\\acme\\tools\\', title: ' Tools fix ' }, 1000)).toEqual({ changes: { followUp: { parentId: 3, prompt: 'Fix it', title: 'Tools fix', repoRoot: 'D:/acme/tools' } } });
    expect(task({ ...RECORDS, followUps: ['Fix it'] }, { prompt: 'Fix it', repo: null, title: null }, 1000)).toEqual({ changes: {} });
    expect(task(RECORDS, { prompt: ' \n ', repo: null, title: null }, 1000)).toEqual({ refused: 'The prompt is empty.' });
    expect(task(RECORDS, { prompt: 'Fix it', repo: 'D:/other', title: null }, 1000)).toEqual({ refused: 'D:/other is not a configured repo root. Repo roots: D:/acme/app, D:/acme/tools.' });
    expect(task({ ...RECORDS, repoRoots: { own: '', all: [] } }, { prompt: 'Fix it', repo: null, title: null }, 1000)).toEqual({ refused: 'Name a repo with --repo. Repo roots: none.' });
  });

  it("leave the session's approval for the operator, replacing an unconfirmed done report, and change nothing for a superseded or setup session (PRD R23, R31)", () => {
    const approval = transition('approval');
    const input = { prompt: '/publish', summary: 'Post the reply', report: 'D:/case/reply.md' };
    const asked = { approval: { workItemId: 3, prompt: '/publish', summary: 'Post the reply', draft: 'D:/case/reply.md', state: 'none' } };

    expect(approval(RECORDS, input, 1000)).toEqual({ changes: { ...asked, workItem: { id: 3, patch: { status: 'awaiting-approval', error: null, statusAt: 1000, readyAt: 1000 } } } });
    // Ready for review keeps its first time; an approval while already awaiting one changes no status time.
    expect(approval({ ...RECORDS, latest: { ...RECORDS.latest!, readyAt: 500 } }, input, 1000)).toEqual({ changes: { ...asked, workItem: { id: 3, patch: { status: 'awaiting-approval', error: null, statusAt: 1000 } } } });
    expect(approval({ ...RECORDS, latest: { ...RECORDS.latest!, status: 'awaiting-approval', readyAt: 500 } }, input, 1000)).toEqual({ changes: { ...asked, workItem: { id: 3, patch: { status: 'awaiting-approval', error: null } } } });
    const unconfirmed = { ...RECORDS, session: { ...RECORDS.session, outcome: 'done' as const }, doneCheck: { sessionId: 's1', attempt: 4 } };
    expect(approval(unconfirmed, input, 1000)).toMatchObject({ changes: { ...asked, doneCheckDropped: 's1' } });
    // A check left from before the session was resumed, whose outcome no longer says done, is not the session's report.
    expect(approval({ ...unconfirmed, session: RECORDS.session }, input, 1000)).not.toHaveProperty('changes.doneCheckDropped');
    expect(approval(SUPERSEDED, input, 1000)).toEqual({ changes: {} });
    expect(approval({ ...RECORDS, session: { ...RECORDS.session, kind: 'setup' } }, input, 1000)).toEqual({ changes: {} });
  });

  it('set the question a running or releasing session waits on, with the fresh ID, and none for a session ended or resumed elsewhere (PRD R70)', () => {
    const question = transition('question');
    const session = RECORDS.session;

    expect(question(RECORDS, { text: 'Which branch?' }, 1000)).toEqual({ changes: { question: { sessionId: 's1', question: { id: 'q1', text: 'Which branch?' } } } });
    expect(question({ ...RECORDS, session: { ...session, released: true, releasing: true } }, { text: 'Which branch?' }, 1000)).toMatchObject({ changes: { question: { sessionId: 's1' } } });
    expect(question({ ...RECORDS, session: { ...session, released: true } }, { text: 'Which branch?' }, 1000)).toEqual({ changes: {} });
    expect(question({ ...RECORDS, session: { ...session, state: 'ended' } }, { text: 'Which branch?' }, 1000)).toEqual({ changes: {} });
  });

  it("set a done report's outcome and make its work item done, or start a done check while a fresh read still lists the ticket; a superseded or setup session's report sets only its outcome (PRD R10)", () => {
    const done = transition('done');

    expect(done(RECORDS, { assigned: false }, 1000)).toEqual({ changes: { reportedDone: 's1', done: 3 } });
    expect(done(RECORDS, { assigned: true }, 1000)).toEqual({ changes: { reportedDone: 's1', doneCheck: 's1' } });
    expect(done(SUPERSEDED, { assigned: true }, 1000)).toEqual({ changes: { reportedDone: 's1' } });
    expect(done({ ...RECORDS, session: { ...RECORDS.session, kind: 'setup' } }, { assigned: false }, 1000)).toEqual({ changes: { reportedDone: 's1' } });
  });

  it("refuse a worktree that git does not list and a link the ticket's source refuses, and complete a done report with the second read", async () => {
    const read = { worktree: async (path: string) => (path === 'D:/wt/1' ? { path: 'D:/wt/1', branch: 'fix-1' } : null), linkRefusal: async () => 'Not this repository.', stillAssigned: async () => true };

    expect(await tools.get('worktree')!.check!({ path: 'D:/wt/1' }, 's1', read)).toEqual({ input: { path: 'D:/wt/1', branch: 'fix-1' } });
    expect(await tools.get('worktree')!.check!({ path: 'D:/other' }, 's1', read)).toEqual({ refused: 'D:/other is not a git worktree.' });
    expect(await tools.get('link')!.check!({ label: 'PR', target: 'https://example.com/pull/2' }, 's1', read)).toEqual({ refused: 'Not this repository.' });
    expect(await tools.get('done')!.check!({}, 's1', read)).toEqual({ input: { assigned: true } });
  });
});

describe("loading a report transition's records", () => {
  it('reads no work item for a question, which declares only a fresh ID, and writes the question with that ID (PRD R70)', () => {
    const written: unknown[] = [];
    const unread = () => {
      throw new Error('Not declared.');
    };
    const store = {
      work: { workItem: unread, ticket: unread, reposBySource: unread, workItemsWithParent: unread },
      sessions: { sessionsFor: unread, updateSession: (id: string, patch: unknown) => written.push([id, patch]) },
      recordFact: (fact: unknown) => written.push(fact),
    } as unknown as ReportStore;
    const session = { ...RECORDS.session, workItemId: 3 } as Session;

    expect(applyReport(store, { settings: {} as never, playbooks: new Map(), newId: () => 'q9' }, 'question', tools.get('question')!, session, { text: 'Which branch?' }, { now: 1000, stopTarget: unread, actions: { push: unread } })).toBeNull();
    expect(written).toEqual([
      ['s1', { question: { id: 'q9', text: 'Which branch?' } }],
      { type: 'report', report: { kind: 'question', text: 'Which branch?' } },
    ]);
  });
});

describe('a report tool added by registration alone', () => {
  const ACME = reportTool({
    args: [{ key: 'note', flag: 'note', meta: 'text', type: 'trimmed', kept: true }],
    offer: 'always',
    usage: true,
    contract: '- {{report}} acme {{session.id}} --note <text>, when acme asks for a note.',
    reads: ['ticketId'],
    apply: ({ ticketId }, input, now) => ({ changes: { link: { ticketId, label: input.note, target: 'https://example.com/note', reportedAt: now, mentioned: false } } }),
    history: (detail) => ({ icon: 'note', text: `Noted ${String(detail['note'])}` }),
  });

  it('types its input from its arguments and its records from its reads, so a mistyped key fails the build', () => {
    const noted = reportTool({
      args: [
        { key: 'note', flag: 'note', meta: 'text', type: 'trimmed' },
        { key: 'by', flag: 'by', meta: 'name', type: 'text', optional: true },
      ],
      offer: 'always',
      usage: true,
      contract: null,
      check: async (input) => ({ input: { ...input, seen: true } }),
      reads: ['freshId'],
      apply: (records, input) => {
        // @ts-expect-error The tool has no `notes` argument.
        void input.notes;
        // @ts-expect-error An optional argument left out is null.
        void input.by.length;
        // @ts-expect-error The tool does not read the ticket.
        void records.ticketId;

        return { changes: input.seen ? { question: { sessionId: records.session.id, question: { id: records.freshId, text: `${input.note} ${input.by ?? ''}` } } } : {} };
      },
    });

    expect(reportInput(noted, { note: ' Ready ' }, 'linux')).toEqual({ note: 'Ready', by: null });
  });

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

    expect(start).toMatchObject({ type: 'start-session', contract: expect.stringContaining('/server.js" report acme s1 --note <text>, when acme asks for a note.\n') });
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
    expect(h.store.work.linksFor(2)).toMatchObject([{ label: 'Ready', target: 'https://example.com/note' }]);
    expect(h.store.ticketHistory(2)!.events.filter((event) => event.type === 'report')).toEqual([
      expect.objectContaining({ actor: 'session', sessionId: session, detail: null, fact: { type: 'report', report: { kind: 'acme', note: 'Ready' } } }),
    ]);
  });
});
