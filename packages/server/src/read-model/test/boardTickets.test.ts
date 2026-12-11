import type { Session, Ticket, Triage } from '@volant/domain/model';
import { describe, expect, it } from 'vitest';
import { boardTicketsOf } from '../boardTickets.js';
import type { PoolView, Snapshot, WorkItemView } from '../../read-model/snapshot.js';
import type { ShownSession } from '../snapshot.js';
import { session as shown } from '../../test/viewFixtures.js';
import { PROVIDER_LABELS, PROVIDERS } from '../../test/helpers.js';
import { BUILT_IN_KEY_LABELS } from '../../test/sourcePlugins.js';

function ticket(id: number, source: string, url: string, snoozed = false): Ticket {
  return { id, source, sourceKey: String(id), ref: `#${id}`, number: String(id), repo: '', sourceId: null, title: `t${id}`, url, assigned: true, pool: false, snoozed, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '', adhocKey: null, blockers: [] };
}

function session(state: Session['state']): ShownSession {
  return shown({ id: 's', workItemId: 0, kind: 'task', provider: 'claude', nativeSessionId: null, shortId: null, cwd: '', state, stateAt: 0, stateDetail: null, outcome: null, outcomeDetail: null, startedAt: 0, endedAt: null, released: false, releasing: false, question: null, reports: [], retiredIds: [] });
}

function item(id: number, owner: Ticket, status: WorkItemView['status'], playbook: string | null, sessions: ShownSession[] = []): WorkItemView {
  return {
    id, ticketId: owner.id, playbook, status, taskPrompt: null, guidance: null, warning: null, error: null, unassignedAt: null, queuedAt: null,
    createdAt: 0, statusAt: 0, runStartedAt: null, readyAt: status === 'awaiting-approval' || status === 'finished' ? 0 : null, arrivedAt: null, doneAt: null, doneReason: null,
    ticket: owner, approval: null, triage: null, state: null, focus: owner.url, sessions, worktree: null, links: [], comments: [], returned: 0, moved: false, approvalSends: false, waits: [], reopenable: false, playbookChoices: [], providerLabels: PROVIDER_LABELS, latestProvider: 'claude', limitContinues: null, repository: null,
  };
}

function triage(playbook: string | null, endedAt: number | null, error: string | null = null): Triage {
  return { id: 1, ticketId: 0, workItemId: null, context: null, playbook, immediacy: null, severity: null, focus: null, model: null, startedAt: 0, endedAt, error };
}

function snapshot(workItems: WorkItemView[], pool: PoolView[], sources: string[]): Snapshot {
  return { workItems, pool, playbooks: [], repos: [], schedules: [], autoStart: true, sources, sourceStates: [], namespaces: { github: 'dev', zoho: 'support' }, configDir: '', errors: { settings: null, playbooks: [], hooks: null, sources: {} }, providers: PROVIDERS, repoKeys: { labels: BUILT_IN_KEY_LABELS, defaultRepositories: {}, prefixes: {} }, primaryRepo: '', repoNames: {} };
}

const issue = (n: number) => `https://github.com/o/r/issues/${n}`;

describe('boardTicketsOf', () => {
  it("gives each work item of a polled source its playbook, panel group and the list row's stripe", () => {
    const cards = boardTicketsOf(
      snapshot(
        [
          item(1, ticket(1, 'github', issue(1)), 'awaiting-approval', 'dev:review-pr'),
          item(2, ticket(2, 'github', issue(2)), 'running', 'dev:qa-failure', [session('waiting')]),
          item(3, ticket(3, 'github', issue(3), true), 'running', 'dev:new-dev', [session('running')]),
          item(4, ticket(4, 'github', issue(4)), 'triaging', null),
          item(5, ticket(5, 'github', issue(5)), 'done', 'dev:other'),
          item(6, ticket(6, 'github', issue(6)), 'failed', null),
        ],
        [],
        ['github'],
      ),
    );

    expect(cards).toEqual([
      { url: issue(1), playbook: 'dev:review-pr', group: 'review', mark: 'review', snoozed: false, stripe: 'turn', links: [], workItemId: 1 },
      { url: issue(2), playbook: 'dev:qa-failure', group: 'blocked', mark: 'question', snoozed: false, stripe: 'warning', links: [], workItemId: 2 },
      { url: issue(3), playbook: 'dev:new-dev', group: 'progress', mark: 'running', snoozed: true, stripe: null, links: [], workItemId: 3 },
      { url: issue(4), playbook: 'dev:triage', group: 'unstarted', mark: 'triaging', snoozed: false, stripe: null, links: [], workItemId: 4 },
      { url: issue(5), playbook: 'dev:other', group: 'done', mark: 'done-session', snoozed: false, stripe: null, links: [], workItemId: 5 },
      { url: issue(6), playbook: null, group: 'blocked', mark: 'failed', snoozed: false, stripe: 'error', links: [], workItemId: 6 },
    ]);
  });

  it('shows a ticket as its open work item, otherwise its latest one, with that work item\'s ID', () => {
    const returning = ticket(1, 'github', issue(1));
    const finished = ticket(2, 'github', issue(2));
    const cards = boardTicketsOf(
      snapshot(
        [
          item(1, returning, 'done', 'dev:review-pr'),
          item(4, returning, 'unstarted', 'dev:review-pr-followup'),
          item(3, returning, 'done', 'dev:other'),
          item(5, finished, 'done', 'dev:new-dev'),
          item(2, finished, 'done', 'dev:other'),
        ],
        [],
        ['github'],
      ),
    );

    expect(cards).toEqual([
      { url: issue(1), playbook: 'dev:review-pr-followup', group: 'unstarted', mark: null, snoozed: false, stripe: null, links: [], workItemId: 4 },
      { url: issue(2), playbook: 'dev:new-dev', group: 'done', mark: 'done-session', snoozed: false, stripe: null, links: [], workItemId: 5 },
    ]);
  });

  it('leaves out tickets of sources not polled and tickets with no URL', () => {
    const cards = boardTicketsOf(
      snapshot(
        [
          item(1, ticket(1, 'github', issue(1)), 'running', 'dev:new-dev'),
          item(2, ticket(2, 'forum', 'https://forum.example.test/t/2'), 'running', 'support:case'),
          item(3, ticket(3, 'adhoc', ''), 'running', null),
        ],
        [],
        ['github', 'adhoc'],
      ),
    );

    expect(cards).toEqual([{ url: issue(1), playbook: 'dev:new-dev', group: 'progress', mark: 'running', snoozed: false, stripe: null, links: [], workItemId: 1 }]);
  });

  it('shows a pool ticket as Unstarted with its triage\'s playbook, over its done work items', () => {
    const picked = ticket(1, 'zoho', 'https://desk.example.test/1', true);
    const cards = boardTicketsOf(
      snapshot(
        [item(1, picked, 'done', 'support:defect')],
        [
          { ticket: picked, focus: null, triage: triage('support:case', 10), links: [], returned: 1, playbookChoices: [], repository: null },
          { ticket: ticket(2, 'zoho', 'https://desk.example.test/2'), focus: null, triage: triage(null, null), links: [], returned: 0, playbookChoices: [], repository: null },
          { ticket: ticket(3, 'zoho', 'https://desk.example.test/3'), focus: null, triage: triage(null, 10, 'Model refused'), links: [], returned: 0, playbookChoices: [], repository: null },
          { ticket: ticket(4, 'zoho', 'https://desk.example.test/4', true), focus: null, triage: null, links: [], returned: 0, playbookChoices: [], repository: null },
          { ticket: ticket(5, 'zoho', ''), focus: null, triage: triage('support:case', 10), links: [], returned: 0, playbookChoices: [], repository: null },
        ],
        ['zoho'],
      ),
    );

    expect(cards).toEqual([
      { url: 'https://desk.example.test/1', playbook: 'support:case', group: 'unstarted', mark: null, snoozed: true, stripe: null, links: [], workItemId: null },
      { url: 'https://desk.example.test/2', playbook: 'support:triage', group: 'unstarted', mark: 'triaging', snoozed: false, stripe: null, links: [], workItemId: null },
      { url: 'https://desk.example.test/3', playbook: null, group: 'unstarted', mark: null, snoozed: false, stripe: null, links: [], workItemId: null },
      { url: 'https://desk.example.test/4', playbook: null, group: 'unstarted', mark: null, snoozed: true, stripe: null, links: [], workItemId: null },
    ]);
  });

  it("gives a card the link URLs of its work item or pool entry", () => {
    const linked = ticket(1, 'github', issue(1));
    const pooled = ticket(2, 'zoho', 'https://desk.example.test/2');
    const link = (target: string) => ({ id: 1, ticketId: 0, label: 'PR', target, reportedAt: 0, mentioned: false });
    const withLinks = (entry: WorkItemView, targets: string[]): WorkItemView => ({ ...entry, links: targets.map(link) });
    const cards = boardTicketsOf(
      snapshot(
        [withLinks(item(1, linked, 'running', 'dev:develop'), ['https://github.com/o/r/pull/7', 'https://example.test/doc']), withLinks(item(2, pooled, 'done', 'support:defect'), ['https://github.com/o/r/issues/8'])],
        [{ ticket: pooled, focus: null, triage: triage('support:case', 10), returned: 1, playbookChoices: [], repository: null, links: [link('https://github.com/o/r/issues/9')] }],
        ['github', 'zoho'],
      ),
    );

    expect(cards).toEqual([
      { url: issue(1), playbook: 'dev:develop', group: 'progress', mark: 'running', snoozed: false, stripe: null, links: ['https://github.com/o/r/pull/7', 'https://example.test/doc'], workItemId: 1 },
      { url: 'https://desk.example.test/2', playbook: 'support:case', group: 'unstarted', mark: null, snoozed: false, stripe: null, links: ['https://github.com/o/r/issues/9'], workItemId: null },
    ]);
  });
});
