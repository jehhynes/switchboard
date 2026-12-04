import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { CodeHost, PullRequestStatus, StackQuery, StackResult } from '@switchboard/core';
import { linkKey, linkKindRegistry } from '@switchboard/core/linkKinds';
import { STACK } from '@switchboard/protocol/changeRoutes';
import { beforeAll, describe, expect, it } from 'vitest';
import { ciTimeouts } from '../../../../../tools/vitest-timeouts.js';
import { PageStack, pullLinkOf } from '../../changes/stack.js';
import type { StackView } from '../../changes/stack.js';
import { isolateGit, makeRepo } from '../../changes/test/gitFixture.js';
import { readModel } from '../../read-model/readModel.js';
import { declared } from '../../routes/test/declared.js';
import { config, setup, T0 } from '../../test/runtimeFixtures.js';
import { WORK_ACTIONS } from '../../test/workActions.js';

beforeAll(() => isolateGit());

const gitTimeout = { timeout: ciTimeouts.testTimeout ?? (process.platform === 'win32' ? 30_000 : 15_000) };

// A code host and its merge requests' link kind, both unknown to Switchboard's built-ins; no GitHub code is registered.
const MERGE_REQUEST = /^https:\/\/code\.example\.com\/([a-z]+\/[a-z]+)\/merge\/(\d+)(?:\/|$)/i;
const REMOTE = /^https:\/\/code\.example\.com\/([a-z]+\/[a-z]+)\.git$/i;
const ACME_KINDS = linkKindRegistry([
  {
    id: 'acme-merge-request',
    kind: {
      match(url) {
        const match = MERGE_REQUEST.exec(url);

        return match === null ? null : { key: `https://code.example.com/${match[1]!.toLowerCase()}/merge/${match[2]!}`, name: `Merge request ${match[2]!}` };
      },
      view(url) {
        const number = MERGE_REQUEST.exec(url)![2]!;

        return { kind: 'pr', rowLabel: `MR !${number}`, badge: number, glyph: '\u{ea64}', tabLabel: `!${number}`, color: null };
      },
    },
  },
]);
const mr = (number: number, path = '') => `https://code.example.com/acme/app/merge/${number}${path}`;
const OPEN: PullRequestStatus = { state: 'open', review: 'approved', checks: 'passing' };

/** The Acme host: it recognises its remotes and merge requests, answers each status read with `OPEN`, and each stack read with `answer.stack`. */
function acmeHost() {
  const reads: string[][] = [];
  const queries: StackQuery[] = [];
  const answer: { stack: StackResult } = { stack: { state: 'absent' } };
  const codeHost: CodeHost = {
    label: 'Acme',
    repositoryOf: (url) => (MERGE_REQUEST.exec(url) ?? REMOTE.exec(url))?.[1]?.toLowerCase() ?? null,
    pullRequests: async (urls) => (reads.push([...urls]), { statuses: Object.fromEntries(urls.map((url) => [url, OPEN])) }),
    stack: async (query) => (queries.push(query), answer.stack),
  };

  return { codeHost, answer, reads, queries };
}

describe('a code host and link kind Switchboard does not ship, with GitHub absent and every source off', gitTimeout, () => {
  it("shows a linked merge request's status on its row and takes the branch's stack from the host before the reflog", async () => {
    const acme = acmeHost();
    const cfg = config();

    cfg.settings.sources = {};

    const { store, runtime, activity } = setup(cfg, () => T0, undefined, undefined, {}, { codeHosts: [acme.codeHost], linkKinds: ACME_KINDS });
    // s2 was branched from s0, so the reflog names s0 as its base; the host says its merge request goes into s1.
    const repo = makeRepo({ 'a.txt': 'a\n' });
    const commit = (name: string) => {
      writeFileSync(join(repo.root, `${name}.txt`), `${name}\n`);
      repo.git('add', '-A');
      repo.git('commit', '-qm', name);
    };

    repo.git('remote', 'add', 'origin', 'https://code.example.com/acme/app.git');
    repo.git('checkout', '-q', '-b', 's0');
    commit('s0');
    repo.git('checkout', '-q', '-b', 's1');
    commit('s1');
    repo.git('checkout', '-q', '-b', 's2', 's0');
    commit('s2');

    const ticket = store.work.insertTicket({ source: 'desk', sourceKey: '9', ref: '#9', sourceId: null, title: 'Case 9', url: 'https://desk.example.com/case/9', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: repo.root } as never);
    const item = store.work.insertWorkItem({ ticketId: ticket.id, playbook: 'dev:fix', status: 'running', createdAt: T0 } as never);

    store.work.addLink({ ticketId: ticket.id, label: 'Fix', target: mr(2, '/diffs'), reportedAt: T0, mentioned: false });
    store.work.addLink({ ticketId: ticket.id, label: 'Docs', target: 'https://example.com/docs', reportedAt: T0, mentioned: false });

    // Pull request status: the link kind tells the merge request and its canonical key, the host that recognises it reads it.
    runtime.pullRequests.read();
    await activity.settled();

    expect(acme.reads).toEqual([[mr(2)]]);
    const row = readModel(runtime.snapshot(), T0, 'W', ACME_KINDS, WORK_ACTIONS).groups.flatMap((group) => group.rows).find((one) => one.workItemId === item.id);

    expect(row?.links.map((link) => [link.label, link.kind])).toEqual([
      ['MR !2', 'pr'],
      ['Docs', 'url'],
    ]);
    expect(runtime.snapshot().pullRequests).toEqual({ [linkKey(ACME_KINDS, mr(2))]: OPEN });

    // Stack evidence: the linked merge request's base, from the host, ranks above the reflog's.
    let linked = true;
    const stack = new PageStack({
      isPage: (key) => key === 'p',
      scope: () => ({ kind: 'page', key: 'p', folder: repo.root, title: '', scopeGen: 1, workItemId: item.id, cwd: repo.root, sessionId: null }),
      codeHosts: [acme.codeHost],
      pullLink: (workItemId) => (linked ? pullLinkOf(ACME_KINDS, store.work, workItemId) : null),
    });
    const read = async (): Promise<StackView> => {
      const reply = declared(STACK, await stack.stack('p', '1'));

      expect(reply.status).toBe(200);
      return reply.body as StackView;
    };
    const base = (view: StackView) => [view.links[0]?.name, view.links[0]?.labels];

    acme.answer.stack = { state: 'found', pr: { number: 2, state: 'open', url: mr(2), head: 's2', headSha: repo.git('rev-parse', 's2').trim(), base: 's1', headRepo: 'acme/app', branchDeleted: false }, stack: null };
    expect(base(await read())).toEqual(['s1', []]);
    expect(acme.queries).toEqual([{ pullRequest: mr(2) }]);

    // Remote recognition: with no linked merge request, the host that recognises origin is asked for the branch's.
    linked = false;
    expect(base(await read())).toEqual(['s1', []]);
    expect(acme.queries.at(-1)).toEqual({ repository: 'acme/app', headRepository: 'acme/app', branch: 's2' });

    // With no merge request on the host, the reflog's base is used, labelled as such.
    acme.answer.stack = { state: 'absent' };
    expect(base(await read())).toEqual(['s0', ['from local history']]);
  });
});
