import type { CodeHost, Link, LogLevel, PullRequestStatus, WorkItem, WorkItemStatus } from '@switchboard/core';
import { linkKey, linkKindRegistry } from '@switchboard/core/linkKinds';
import { githubGhPath, GithubCodeHost } from '@switchboard/github';
import type { Gh } from '@switchboard/github';
import { describe, expect, it, vi } from 'vitest';
import { Activity } from '../../activity.js';
import { readModel } from '../../read-model/readModel.js';
import { STATUS_WORDS } from '../../read-model/history.js';
import { PULL_REQUESTS_FOCUS_MS, PullRequestStatuses } from '../pullRequests.js';
import { busyWith } from '../../test/helpers.js';
import { config, FakeSource, setup, T0 } from '../../test/runtimeFixtures.js';
import { LINK_KINDS } from '../../test/linkKinds.js';
import { WORK_ACTIONS } from '../../test/workActions.js';

// A code host GitHub knows nothing of, with its merge requests a link kind the service is given, so these tests use no GitHub code.
const MERGE_REQUEST = /^https:\/\/code\.example\.com\/([a-z]+\/[a-z]+)\/merge\/(\d+)(?:\/|$)/i;

const linkKinds = linkKindRegistry([
  {
    id: 'acme-merge-request',
    kind: {
      match(url) {
        const match = MERGE_REQUEST.exec(url);

        return match === null ? null : { key: `https://code.example.com/${match[1]!.toLowerCase()}/merge/${match[2]!}`, name: `Merge request ${match[2]!}` };
      },
      view: (url) => ({ kind: 'pr', rowLabel: url, badge: url, glyph: '', tabLabel: url, color: null }),
    },
  },
]);

const mr = (number: number, path = '') => `https://code.example.com/acme/app/merge/${number}${path}`;
const OPEN: PullRequestStatus = { state: 'open', review: null, checks: 'running' };
const MERGED: PullRequestStatus = { state: 'merged', review: 'approved', checks: 'passing' };

/** A stub code host that recognises code.example.com and answers each read with `answer`. */
function acmeHost(answer: (urls: readonly string[]) => Promise<Awaited<ReturnType<CodeHost['pullRequests']>>>) {
  const asked: string[][] = [];
  const host: CodeHost = {
      label: 'Acme',
    repositoryOf: (url) => MERGE_REQUEST.exec(url)?.[1] ?? null,
    pullRequests: (urls) => (asked.push([...urls]), answer(urls)),
    stack: async () => ({ state: 'absent' }),
  };

  return { host, asked };
}

/** The status service built from only its declared inputs: the code hosts and the open work items' links. */
function service(codeHosts: CodeHost[], links: Record<number, string[]>, statuses: Record<number, WorkItemStatus> = {}, deadlineMs?: number) {
  const activity = new Activity();
  const logs: [string, LogLevel | undefined][] = [];
  let changes = 0;
  let now = T0;
  const work = {
    workItemsWithStatus: (status: WorkItemStatus) => Object.keys(links).map(Number).filter((id) => (statuses[id] ?? 'running') === status).map((id) => ({ ticketId: id }) as WorkItem),
    linksFor: (ticketId: number) => (links[ticketId] ?? []).map((target) => ({ target }) as Link),
  };
  const statusesService = new PullRequestStatuses({ codeHosts, linkKinds, store: { work }, activity, changed: () => changes++, now: () => now, log: (line, level) => logs.push([line, level]), ...(deadlineMs === undefined ? {} : { deadlineMs }) });

  return { service: statusesService, activity, logs, changes: () => changes, advance: (ms: number) => (now += ms) };
}

describe('PullRequestStatuses', () => {
  it("reads the pull request links of open work items from the code host that recognises them, by canonical key, as a read a restart waits for", async () => {
    const { host, asked } = acmeHost(async (urls) => ({ statuses: Object.fromEntries(urls.map((url) => [url, OPEN])) }));
    const other = acmeHost(async () => ({ statuses: {} }));
    const { service: statuses, activity, changes } = service([{ ...other.host, repositoryOf: () => null }, host], { 1: [mr(5, '/files'), mr(5), 'https://example.com/doc', mr(6)], 2: [mr(7)] }, { 2: 'done' });

    statuses.read();
    expect(busyWith(activity)).toEqual(['pull requests are being read']);
    await activity.settled();

    expect(other.asked).toEqual([]);
    expect(asked).toEqual([[mr(5), mr(6)]]);
    expect(statuses.view()).toEqual({ [mr(5)]: OPEN, [mr(6)]: OPEN });
    expect(changes()).toBe(1);
  });

  it('reads the links of work items in every status but done', async () => {
    const all = Object.keys(STATUS_WORDS) as WorkItemStatus[];
    const { host, asked } = acmeHost(async () => ({ statuses: {} }));
    const { service: statuses, activity } = service(
      [host],
      Object.fromEntries(all.map((_, index) => [index, [mr(index)]])),
      Object.fromEntries(all.map((status, index) => [index, status])),
    );

    statuses.read();
    await activity.settled();

    expect(asked.map((urls) => [...urls].sort())).toEqual([all.flatMap((status, index) => (status === 'done' ? [] : [mr(index)])).sort()]);
  });

  it('skips a pull request last read as merged, keeps what was read when a read fails or throws, and logs why', async () => {
    let answer: (urls: readonly string[]) => Promise<Awaited<ReturnType<CodeHost['pullRequests']>>> = async () => ({ statuses: { [mr(5)]: MERGED, [mr(6)]: OPEN } });
    const { host, asked } = acmeHost((urls) => answer(urls));
    const { service: statuses, activity, logs } = service([host], { 1: [mr(5), mr(6)] });

    statuses.read();
    await activity.settled();
    answer = async () => ({ error: 'The host did not answer.' });
    statuses.read();
    await activity.settled();
    answer = async () => {
      throw new Error('socket closed');
    };
    statuses.read();
    await activity.settled();

    expect(asked).toEqual([[mr(5), mr(6)], [mr(6)], [mr(6)]]);
    expect(statuses.view()).toEqual({ [mr(5)]: MERGED, [mr(6)]: OPEN });
    expect(logs).toEqual([
      ['pull requests not read: The host did not answer.', 'warn'],
      ['pull requests not read: socket closed', 'warn'],
    ]);
  });

  it('gives up on a code host that never answers at the deadline, so the other hosts are read, a restart need not wait and the next read asks again', async () => {
    let answer: () => Promise<Awaited<ReturnType<CodeHost['pullRequests']>>> = () => new Promise(() => {});
    const hung = acmeHost(() => answer());
    const other = acmeHost(async (urls) => ({ statuses: Object.fromEntries(urls.map((url) => [url, OPEN])) }));
    const { service: statuses, activity, logs } = service(
      [{ ...hung.host, repositoryOf: (url) => (url === mr(5) ? 'acme/app' : null) }, other.host],
      { 1: [mr(5), mr(6)] },
      {},
      50,
    );

    statuses.read();
    await activity.settled();

    expect(busyWith(activity)).toEqual([]);
    expect(other.asked).toEqual([[mr(6)]]);
    expect(statuses.view()).toEqual({ [mr(6)]: OPEN });
    expect(logs).toEqual([['pull requests not read: the code host did not answer within 0.05 seconds', 'warn']]);

    answer = async () => ({ statuses: { [mr(5)]: MERGED } });
    statuses.read();
    await activity.settled();

    expect(hung.asked).toEqual([[mr(5)], [mr(5)]]);
    expect(statuses.view()).toEqual({ [mr(5)]: MERGED, [mr(6)]: OPEN });
  });

  it('reads once more after a read in flight when asked during it, and applies nothing once stopped', async () => {
    const gates: ((status: PullRequestStatus) => void)[] = [];
    const { host, asked } = acmeHost((urls) => new Promise((done) => gates.push((status) => done({ statuses: Object.fromEntries(urls.map((url) => [url, status])) }))));
    const { service: statuses, activity, changes } = service([host], { 1: [mr(5)] });

    statuses.read();
    statuses.read();
    statuses.read();
    await vi.waitFor(() => expect(gates).toHaveLength(1));
    gates.shift()!(OPEN);
    await vi.waitFor(() => expect(gates).toHaveLength(1));
    statuses.stop();
    gates.shift()!(MERGED);
    await activity.settled();

    expect(asked).toHaveLength(2);
    expect(statuses.view()).toEqual({ [mr(5)]: OPEN });
    expect(changes()).toBe(1);
    statuses.read();
    expect(asked).toHaveLength(2);
  });

  it('starts a read asked for at any moment while the one before it ends', async () => {
    for (let ticks = 0; ticks < 12; ticks++) {
      let release = () => {};
      const { host, asked } = acmeHost(() => new Promise((done) => (release = () => done({ statuses: {} }))));
      const { service: statuses, activity } = service([host], { 1: [mr(5)] });

      statuses.read();
      await vi.waitFor(() => expect(asked).toHaveLength(1));
      release();

      for (let tick = 0; tick < ticks; tick++) {
        await Promise.resolve();
      }

      statuses.read();
      await vi.waitFor(() => expect(asked.length).toBeGreaterThan(1));
      release();
      await activity.settled();
      expect(asked, `asked ${ticks} microtasks after the read's answer`).toHaveLength(2);
    }
  });

  it('reads again when a page comes to the front, at most every PULL_REQUESTS_FOCUS_MS, and asks nothing without a host for the link', async () => {
    const { host, asked } = acmeHost(async () => ({ statuses: {} }));
    const { service: statuses, activity, advance } = service([host], { 1: [mr(5), 'https://example.com/x'] });

    statuses.refresh();
    await activity.settled();
    statuses.refresh();
    await activity.settled();
    expect(asked).toHaveLength(1);
    advance(PULL_REQUESTS_FOCUS_MS);
    statuses.refresh();
    await activity.settled();
    expect(asked).toHaveLength(2);

    const none = service([], { 1: [mr(5)] });

    none.service.read();
    await none.activity.settled();
    expect(none.changes()).toBe(0);
  });
});

describe('pull request status for any source', () => {
  it("shows a Zoho ticket's linked pull request status with every GitHub source off, read with the gh that source names (PRD R92)", async () => {
    const cfg = config();
    const github = cfg.settings.sources['github']!;

    cfg.settings.sources['github'] = { ...github, options: { repo: 'acme/app', ghPath: '/opt/gh' } };
    cfg.settings.sources['desk'] = { ...github, kind: 'zoho', options: {} };

    const desk = new FakeSource();
    const paths: string[] = [];
    const gh = vi.fn<Gh>(async () => ({ json: { data: { p0: { pullRequest: { state: 'OPEN', isDraft: false, reviewDecision: 'APPROVED', commits: { nodes: [{ commit: { statusCheckRollup: { state: 'SUCCESS' } } }] } } } } } }));
    const codeHost = new GithubCodeHost((repo) => githubGhPath(cfg.settings.sources, repo), (path) => (paths.push(path), gh));
    const { store, source, runtime, activity } = setup(cfg, () => T0, undefined, undefined, { desk }, { codeHosts: [codeHost] });

    expect(runtime.sources.setEnabled('github', false)).toBeNull();
    desk.result = { tickets: [{ sourceKey: '9', ref: '#9', repo: '', sourceId: null, title: 'Case 9', url: 'https://desk.example.com/case/9', assigned: true, pool: false, sortAt: null, enteredAt: null }] };
    await runtime.sources.poll('desk');
    await activity.settled();
    // The case names the pull request in two spellings; it shows once, with its status.
    store.work.addLink({ ticketId: 1, label: 'Fix', target: 'https://github.com/Acme/App/pull/12/files', reportedAt: T0, mentioned: false });
    store.work.addLink({ ticketId: 1, label: 'Pull request #12', target: 'https://github.com/acme/app/pull/12', reportedAt: T0, mentioned: true });
    await runtime.sources.poll('desk');
    await activity.settled();

    expect(source.polls).toBe(0);
    expect(store.work.ticket(1)?.source).toBe('desk');
    expect(paths).toEqual(['/opt/gh']);
    expect(gh.mock.calls[0]![0]).toContain('repository(owner: "acme", name: "app") { pullRequest(number: 12)');
    const row = readModel(runtime.snapshot(), T0, 'W', LINK_KINDS, WORK_ACTIONS).groups.flatMap((group) => group.rows).find((one) => one.workItemId === 1);
    expect(row?.links.filter((link) => link.kind === 'pr')).toEqual([expect.objectContaining({ url: 'https://github.com/Acme/App/pull/12/files', mentioned: false })]);
    expect(runtime.snapshot().pullRequests?.[linkKey(LINK_KINDS, 'https://github.com/acme/app/pull/12')]).toEqual({ state: 'open', review: 'approved', checks: 'passing' });
  });
});
