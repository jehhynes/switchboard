import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Ticket } from '@switchboard/domain/model';
import { linkKindRegistry, linksIn } from '@switchboard/domain/links/linkKinds';
import { githubLinkKinds } from '@switchboard/github/links';
import { describe, expect, it, vi } from 'vitest';
import { parseZohoConfig } from '../config.js';
import type { ZohoConfig } from '../config.js';
import type { DeskGet, DeskResult } from '../desk.js';
import { TEAMS_TTL_MS, ZohoSource } from '../source.js';
import { stripHtml } from '../text.js';

// The link finder the server gives a source, with GitHub's link kinds as the server's composition root lists them.
const findLinks = (texts: readonly string[]) => linksIn(linkKindRegistry(githubLinkKinds), texts);

const fixture = (name: string): unknown => JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', `${name}.json`), 'utf8'));

const SELF = '8000000000000000001';
const SEARCH = '/tickets/search?status=Open&customField1=cf_queue%3ASupport&sortBy=createdTime&limit=100&from=0';
const SEARCH_2 = SEARCH.replace(/from=0$/, 'from=100');
const TEAMS = ['Helpdesk', 'Support', 'Onboarding', 'Marketing', 'Engagement'];
const CONFIG = (
  parseZohoConfig({
    orgId: '700000001',
    agentId: SELF,
    tokenCommand: 'print-token',
    scopeField: 'cf_queue',
    scopeValue: 'Support',
    scopeHistoryField: 'Queue',
    poolTeams: TEAMS,
    automationAgentIds: ['8000000000000000002'],
    contextFields: ['cf_queue', 'cf_user_id', 'cf_account_id', 'cf_page_url'],
  }) as { value: ZohoConfig }
).value;

/** Answers Desk paths from fixtures; fails on an unexpected path. */
function desk(overrides: Record<string, DeskResult> = {}) {
  const threads = fixture('threads') as { id: string }[];
  const answers: Record<string, DeskResult> = {
    '/teams': { json: fixture('teams') },
    [SEARCH]: { json: fixture('search') },
    [`/tickets/${(fixture('ticket') as { id: string }).id}`]: { json: fixture('ticket') },
    ...overrides,
  };

  return vi.fn<DeskGet>(async (path) => {
    const id = (fixture('ticket') as { id: string }).id;
    const override = overrides[path];

    if (override !== undefined) {
      return override;
    }

    if (path === `/tickets/${id}/conversations?limit=100`) {
      return { json: fixture('conversations') };
    }

    if (path === `/tickets/${id}/history?limit=100` || path === `/tickets/${id}/history?from=1&limit=100`) {
      return { json: fixture('history') };
    }

    // Other tickets' histories default to none, so their scope entry falls back to creation.
    if (/^\/tickets\/\d+\/history\?from=\d+&limit=100$/.test(path) && answers[path] === undefined) {
      return { json: [] };
    }

    const thread = /\/threads\/(\d+)$/.exec(path)?.[1];

    if (thread !== undefined) {
      return { json: threads.find((entry) => entry.id === thread) ?? null };
    }

    const answer = answers[path];

    if (answer === undefined) {
      throw new Error(`unexpected path ${path}`);
    }

    return answer;
  });
}

const search = fixture('search') as { data: { ticketNumber: string; id: string; createdTime: string; customerResponseTime: string | null; assigneeId: string | null; cf: { cf_queue: string | null } }[] };
const inScope = search.data.filter((row) => row.cf.cf_queue === 'Support');

describe('ZohoSource.poll', () => {
  it('lists Support tickets by ticket number with the internal ID: none of them yours, the unclaimed ones in the pool, and another engineer’s left out', async () => {
    const get = desk();
    const result = await new ZohoSource(CONFIG, get).poll();

    expect(get.mock.calls.map(([path]) => path)).toEqual(['/teams', SEARCH, ...inScope.slice(0, 3).map((row) => `/tickets/${row.id}/history?from=1&limit=100`)]);
    expect(search.data).toHaveLength(17);
    // Recorded live: three Support tickets held by support agents, so in the pool, and two by an engineer, so left out and their histories not read.
    expect(result).toEqual({
      tickets: inScope.slice(0, 3).map((row) => ({
        sourceKey: row.ticketNumber,
        ref: `#${row.ticketNumber}`,
        repo: '',
        sourceId: row.id,
        title: `Ticket ${row.ticketNumber}`,
        url: `https://desk.example.test/tickets/${row.ticketNumber}`,
        assigned: false,
        pool: true,
        sortAt: Date.parse(row.customerResponseTime ?? row.createdTime),
        // The recorded ticket's history returns it to Open at 00:53; the others have none, so they count from creation.
        enteredAt: row.id === (fixture('ticket') as { id: string }).id ? Date.parse('2026-10-03T00:53:39.000Z') : Date.parse(row.createdTime),
      })),
    });
    expect(inScope).toHaveLength(5);
  });

  it('pages until a short page and fails past maxPages', async () => {
    const full = { json: { data: Array.from({ length: 100 }, (_, n) => ({ id: String(n), ticketNumber: String(n), subject: 's', webUrl: 'u', assigneeId: null, cf: { cf_queue: null } })) } };
    const get = desk({ [SEARCH]: full, [SEARCH_2]: { empty: true } });

    expect(await new ZohoSource(CONFIG, get).poll()).toEqual({ tickets: [] });
    expect(get).toHaveBeenCalledTimes(3);

    expect(await new ZohoSource({ ...CONFIG, maxPages: 1 }, desk({ [SEARCH]: full })).poll()).toEqual({
      error: 'More than 1 pages of Open tickets in scope; raise sources.zoho.maxPages.',
    });
  });

  it('fails the poll when the teams cannot be read, and on any Desk error', async () => {
    expect(await new ZohoSource(CONFIG, desk({ '/teams': { json: { teams: [] } } })).poll()).toEqual({
      error: 'Zoho Desk returned no teams, so sources.zoho.poolTeams cannot be matched.',
    });
    expect(await new ZohoSource({ ...CONFIG, poolTeams: [] }, desk({ '/teams': { json: { teams: [] } } })).poll()).toMatchObject({ tickets: expect.any(Array) });
    expect(await new ZohoSource(CONFIG, desk({ '/teams': { error: 'Zoho Desk rate-limited the read.' } })).poll()).toEqual({ error: 'Zoho Desk rate-limited the read.' });
    expect(await new ZohoSource(CONFIG, desk({ [SEARCH]: { json: { data: 'x' } } })).poll()).toEqual({ error: 'Zoho Desk returned an unexpected response.' });
  });

  it('marks your own ticket assigned and not in the pool', async () => {
    const mine = { json: { data: [{ id: '1', ticketNumber: '9', subject: 's', webUrl: 'u', assigneeId: SELF, cf: { cf_queue: 'Support' } }] } };

    expect(await new ZohoSource(CONFIG, desk({ [SEARCH]: mine })).poll()).toEqual({
      tickets: [{ sourceKey: '9', ref: '#9', repo: '', sourceId: '1', title: 's', url: 'u', assigned: true, pool: false, sortAt: null, enteredAt: null }],
    });
  });

  it('enters scope at the later of the last change of the scope field to its value and the last change to Open, reading the history again only when the ticket changes', async () => {
    const id = (fixture('ticket') as { id: string }).id;
    const row = (modifiedTime?: string) => ({
      id,
      ticketNumber: '7',
      subject: 's',
      webUrl: 'u',
      status: 'Open',
      createdTime: '2026-09-01T00:00:00Z',
      ...(modifiedTime === undefined ? {} : { modifiedTime }),
      assigneeId: null,
      cf: { cf_queue: 'Support' },
    });
    const page = (modifiedTime?: string) => ({ [SEARCH]: { json: { data: [row(modifiedTime)] } } });
    const entered = async (source: ZohoSource) => ((await source.poll()) as { tickets: { enteredAt: number | null }[] }).tickets[0]?.enteredAt;

    // The fixture: moved to Support at 18:52, then Open → Deferred → Open, which is out of scope and back.
    const get = desk(page('2026-10-03T01:00:00Z'));
    const source = new ZohoSource(CONFIG, get);
    expect(await entered(source)).toBe(Date.parse('2026-10-03T00:53:39.000Z'));
    expect(await entered(source)).toBe(Date.parse('2026-10-03T00:53:39.000Z'));
    expect(get.mock.calls.filter(([path]) => path.includes('/history?'))).toHaveLength(1);

    // A move back to the scope value counts; a move to another value and another field's change do not.
    const history = [
      { eventTime: '2026-10-04T12:00:00Z', changes: [{ field: 'Team', newValue: 'Support' }] },
      { eventTime: '2026-10-04T00:00:00Z', changes: [{ field: 'Queue', oldValue: 'General', newValue: 'Support' }] },
      { eventTime: '2026-10-03T00:00:00Z', changes: [{ field: 'Queue', oldValue: 'Support', newValue: 'General' }] },
      { eventTime: '2026-10-02T00:00:00Z', changes: [{ field: 'Status', oldValue: 'On Hold', newValue: 'Open' }] },
    ];
    const changed = desk({ ...page(), [`/tickets/${id}/history?from=1&limit=100`]: { json: history } });
    const again = new ZohoSource(CONFIG, changed);
    expect(await entered(again)).toBe(Date.parse('2026-10-04T00:00:00Z'));
    // Without scopeHistoryField, only the change to Open counts.
    expect(await entered(new ZohoSource({ ...CONFIG, scopeHistoryField: '' }, desk({ ...page(), [`/tickets/${id}/history?from=1&limit=100`]: { json: history } })))).toBe(Date.parse('2026-10-02T00:00:00Z'));
    // Without a modifiedTime the history is read on every poll.
    await again.poll();
    expect(changed.mock.calls.filter(([path]) => path.includes('/history?'))).toHaveLength(2);

    // No scope change in the history: the ticket's creation.
    expect(await entered(new ZohoSource(CONFIG, desk({ ...page(), [`/tickets/${id}/history?from=1&limit=100`]: { json: [history[0]] } })))).toBe(Date.parse('2026-09-01T00:00:00Z'));
    expect(await new ZohoSource(CONFIG, desk({ ...page(), [`/tickets/${id}/history?from=1&limit=100`]: { error: 'Zoho Desk rate-limited the read.' } })).poll()).toEqual({
      error: 'Zoho Desk rate-limited the read.',
    });
  });

  it('reads older history pages until a scope change, falling back to creation when the history ends without one and to null past ten pages', async () => {
    const id = (fixture('ticket') as { id: string }).id;
    const data = [{ id, ticketNumber: '7', subject: 's', webUrl: 'u', status: 'Open', createdTime: '2026-09-01T00:00:00Z', assigneeId: null, cf: { cf_queue: 'Support' } }];
    const noise = (n: number) => Array.from({ length: n }, () => ({ eventTime: '2026-10-04T00:00:00Z', changes: [{ field: 'Priority', newValue: 'High' }] }));
    const escalated = { eventTime: '2026-09-10T00:00:00Z', changes: [{ field: 'Queue', oldValue: 'General', newValue: 'Support' }] };
    const pages = (second: unknown[]) =>
      desk({
        [SEARCH]: { json: { data } },
        [`/tickets/${id}/history?from=1&limit=100`]: { json: noise(100) },
        [`/tickets/${id}/history?from=101&limit=100`]: { json: second },
      });
    const entered = async (get: ReturnType<typeof desk>) => ((await new ZohoSource(CONFIG, get).poll()) as { tickets: { enteredAt: number | null }[] }).tickets[0]?.enteredAt;

    expect(await entered(pages([...noise(3), escalated]))).toBe(Date.parse('2026-09-10T00:00:00Z'));
    expect(await entered(pages(noise(3)))).toBe(Date.parse('2026-09-01T00:00:00Z'));

    // Ten full pages without a scope change: unknown rather than the creation, so Switchboard keeps the time it has.
    const long = vi.fn<DeskGet>(async (path) =>
      path === '/teams' ? { json: fixture('teams') } : path.startsWith('/tickets/search') ? { json: { data } } : { json: noise(100) },
    );
    expect(await entered(long)).toBeNull();
    expect(long.mock.calls.filter(([path]) => path.includes('/history?'))).toHaveLength(10);
  });

  it('reads the history again when modifiedTime changes, and forgets tickets that left', async () => {
    const id = (fixture('ticket') as { id: string }).id;
    let rows: object[] = [];
    const get = vi.fn<DeskGet>(async (path) => {
      if (path === '/teams') {
        return { json: fixture('teams') };
      }

      return path.startsWith('/tickets/search') ? { json: { data: rows } } : { json: [] };
    });
    const row = (modifiedTime: string) => ({ id, ticketNumber: '7', subject: 's', webUrl: 'u', status: 'Open', createdTime: '2026-09-01T00:00:00Z', modifiedTime, assigneeId: null, cf: { cf_queue: 'Support' } });
    const source = new ZohoSource(CONFIG, get);
    const reads = () => get.mock.calls.filter(([path]) => path.includes('/history?')).length;

    rows = [row('a')];
    await source.poll();
    await source.poll();
    expect(reads()).toBe(1);
    rows = [row('b')];
    await source.poll();
    expect(reads()).toBe(2);
    rows = [];
    await source.poll();
    rows = [row('b')];
    await source.poll();
    expect(reads()).toBe(3);
  });

  it('reads a current ticket the search omits on its own, keeping it while it is still Open and in scope, with no memory of earlier polls', async () => {
    const row = (id: string, status = 'Open') => ({ id, ticketNumber: `9${id}`, subject: 's', webUrl: 'u', status, assigneeId: SELF, cf: { cf_queue: 'Support' } });
    let rows: object[] = [row('1'), row('2'), row('3')];
    const detail: Record<string, DeskResult> = {};
    const get = vi.fn<DeskGet>(async (path) => {
      if (path === '/teams') {
        return { json: fixture('teams') };
      }

      if (path === SEARCH) {
        return { json: { data: rows } };
      }

      return detail[path] ?? { json: [] };
    });
    // A new source for each poll, as after a server restart or a settings reload, so only `current` names the tickets to read again.
    const poll = (ids: (string | null)[]) => new ZohoSource(CONFIG, get).poll(ids.map((sourceId) => ({ sourceId }) as Ticket));
    const keys = async (ids: (string | null)[]) => ((await poll(ids)) as { tickets: { sourceKey: string }[] }).tickets.map((ticket) => ticket.sourceKey);
    const details = () => get.mock.calls.map(([path]) => path).filter((path) => /^\/tickets\/\d+$/.test(path));

    expect(await keys(['1', '2'])).toEqual(['91', '92', '93']);
    expect(details()).toEqual([]);

    // 1 is still Open and in scope, 2 was closed, 3 was deleted, 4 and 5 are in the trash, still Open, and a ticket without an ID is not read.
    rows = [];
    detail['/tickets/1'] = { json: row('1') };
    detail['/tickets/2'] = { json: row('2', 'Closed') };
    detail['/tickets/3'] = { error: 'Zoho Desk answered HTTP 404 for /tickets/3.', status: 404 };
    detail['/tickets/4'] = { json: { ...row('4'), isTrashed: true } };
    detail['/tickets/5'] = { json: { ...row('5'), isDeleted: true } };
    expect(await keys(['1', '2', '3', '4', '5', null])).toEqual(['91']);
    expect(details()).toEqual(['/tickets/1', '/tickets/2', '/tickets/3', '/tickets/4', '/tickets/5']);

    // A failed read fails the poll, so the ticket is not reported gone, and the next poll reads it again.
    detail['/tickets/1'] = { error: 'Zoho Desk answered HTTP 500 for /tickets/1.', status: 500 };
    expect(await poll(['1'])).toEqual({ error: 'Zoho Desk answered HTTP 500 for /tickets/1.' });
    detail['/tickets/1'] = { json: row('1', 'Closed') };
    expect(await keys(['1'])).toEqual([]);
    expect(details()).toEqual(['/tickets/1', '/tickets/2', '/tickets/3', '/tickets/4', '/tickets/5', '/tickets/1', '/tickets/1']);
  });

  it('fails the poll when the search answers without its list or with a row that lacks its ID, assignee or scope field, so no ticket leaves (PRD R88)', async () => {
    const row = { id: '1', ticketNumber: '91', subject: 's', webUrl: 'u', assigneeId: SELF, cf: { cf_queue: 'Support' } };
    const poll = (answer: DeskResult) => new ZohoSource(CONFIG, desk({ [SEARCH]: answer })).poll();
    const { cf: _cf, ...noCf } = row;
    const { assigneeId: _assignee, ...noAssignee } = row;
    const { id: _id, ...noId } = row;

    expect(await poll({ json: {} })).toEqual({ error: 'Zoho Desk returned an unexpected response.' });
    expect(await poll({ json: null })).toEqual({ error: 'Zoho Desk returned an unexpected response.' });

    for (const bad of [noCf, { ...row, cf: {} }, { ...row, cf: { cf_queue: 7 } }, noAssignee, noId, null]) {
      expect(await poll({ json: { data: [bad] } })).toEqual({ error: 'Zoho Desk returned a ticket without its ID, assignee or cf_queue.' });
    }

    // No content and an empty list are valid empty answers.
    expect(await poll({ empty: true })).toEqual({ tickets: [] });
    expect(await poll({ json: { data: [] } })).toEqual({ tickets: [] });
  });

  it('fails the poll when a confirming read answers empty or without the status, assignee or scope field, so the ticket does not leave (PRD R88)', async () => {
    const row = { id: '1', ticketNumber: '91', subject: 's', webUrl: 'u', status: 'Open', assigneeId: SELF, cf: { cf_queue: 'Support' } };
    const poll = (answer: DeskResult) => new ZohoSource(CONFIG, desk({ [SEARCH]: { json: { data: [] } }, '/tickets/1': answer, '/tickets/1/history?from=1&limit=100': { json: [] } })).poll([{ sourceId: '1' } as Ticket]);
    const { status: _status, ...noStatus } = row;
    const { cf: _cf, ...noCf } = row;
    const { assigneeId: _assignee, ...noAssignee } = row;

    expect(await poll({ empty: true })).toEqual({ error: 'Zoho Desk returned an unexpected response.' });
    expect(await poll({ json: {} })).toEqual({ error: 'Zoho Desk returned a ticket without its ID, assignee or cf_queue.' });
    expect(await poll({ json: noCf })).toEqual({ error: 'Zoho Desk returned a ticket without its ID, assignee or cf_queue.' });
    expect(await poll({ json: noAssignee })).toEqual({ error: 'Zoho Desk returned a ticket without its ID, assignee or cf_queue.' });
    expect(await poll({ json: noStatus })).toEqual({ error: 'Zoho Desk returned ticket 1 without its status.' });

    // A complete read still decides: kept while Open and in scope, gone when closed or in the trash, whatever else it carries.
    expect(await poll({ json: row })).toMatchObject({ tickets: [{ sourceKey: '91', assigned: true }] });
    expect(await poll({ json: { ...row, status: 'Closed' } })).toEqual({ tickets: [] });
    expect(await poll({ json: { id: '1', isTrashed: true } })).toEqual({ tickets: [] });
  });

  it('fails the poll when the teams answer without their list or with a team that lacks its ID, name or agents, and reads no content as no teams', async () => {
    const team = { id: '1', name: 'Helpdesk', agents: ['2', { id: '3' }], derivedAgents: [] };
    const { agents: _agents, ...noAgents } = team;
    const { name: _name, ...noName } = team;
    const poll = (answer: DeskResult, config = CONFIG) => new ZohoSource(config, desk({ '/teams': answer })).poll();

    expect(await poll({ json: {} })).toEqual({ error: 'Zoho Desk returned teams without their list.' });
    expect(await poll({ json: null })).toEqual({ error: 'Zoho Desk returned teams without their list.' });

    for (const bad of [noAgents, noName, { ...team, id: null }, { ...team, agents: [null] }, { ...team, agents: [{}] }, { ...team, derivedAgents: 'x' }, 'Helpdesk']) {
      expect(await poll({ json: { teams: [bad] } })).toEqual({ error: 'Zoho Desk returned a team without its ID, name or agents.' });
    }

    expect(await poll({ empty: true })).toEqual({ error: 'Zoho Desk returned no teams, so sources.zoho.poolTeams cannot be matched.' });
    expect(await poll({ empty: true }, { ...CONFIG, poolTeams: [] })).toMatchObject({ tickets: expect.any(Array) });
    // A team without derivedAgents or with null ones, and agents given as objects, still place their members.
    const mine = { [SEARCH]: { json: { data: [{ id: '1', ticketNumber: '9', subject: 's', webUrl: 'u', assigneeId: '3', cf: { cf_queue: 'Support' } }] } } };
    const { derivedAgents: _derived, ...plain } = team;
    for (const teams of [[plain], [{ ...team, derivedAgents: null }]]) {
      expect(await new ZohoSource(CONFIG, desk({ ...mine, '/teams': { json: { teams } } })).poll()).toMatchObject({ tickets: [{ sourceKey: '9', pool: true }] });
    }
  });

  it('fails the poll when a listed ticket lacks its number, subject or link, or a history page is malformed, naming what was wrong', async () => {
    const row = { id: '1', ticketNumber: '91', subject: 's', webUrl: 'u', assigneeId: SELF, cf: { cf_queue: 'Support' } };
    const poll = (rows: object[], history: DeskResult = { json: [] }) => new ZohoSource(CONFIG, desk({ [SEARCH]: { json: { data: rows } }, '/tickets/1/history?from=1&limit=100': history })).poll();
    const { ticketNumber: _number, ...noNumber } = row;
    const { subject: _subject, ...noSubject } = row;
    const { webUrl: _url, ...noUrl } = row;

    for (const bad of [noNumber, noSubject, noUrl]) {
      expect(await poll([bad])).toEqual({ error: 'Zoho Desk returned ticket 1 without its number, subject or link.' });
    }

    expect(await poll([{ ...row, createdTime: 1 }])).toEqual({ error: 'Zoho Desk returned ticket 1 with a malformed createdTime.' });
    expect(await poll([row], { json: { data: [] } })).toEqual({ error: 'Zoho Desk returned the history of ticket 1 without its list.' });
    expect(await poll([row], { json: [{ changes: [] }] })).toEqual({ error: 'Zoho Desk returned a history event of ticket 1 without its time.' });
    expect(await poll([row], { json: [{ eventTime: '2026-10-01T10:00:00.000Z', changes: 'Status' }] })).toEqual({ error: 'Zoho Desk returned a history event of ticket 1 with malformed changes.' });
    expect(await poll([row], { json: [{ eventTime: '2026-10-01T10:00:00.000Z', changes: [{ newValue: 'Open' }] }] })).toEqual({
      error: 'Zoho Desk returned a history event of ticket 1 with malformed changes.',
    });
    // Non-field-change history events (such as mail or follower events) omit `changes` or carry null; they are ignored.
    expect(
      await poll([{ ...row, createdTime: '2026-09-01T00:00:00Z' }], {
        json: [{ name: 'Mail_Response_Received', eventTime: '2026-10-01T10:00:00.000Z' }, { eventTime: '2026-10-01T09:00:00.000Z', changes: null }],
      }),
    ).toMatchObject({ tickets: [{ sourceKey: '91', enteredAt: Date.parse('2026-09-01T00:00:00Z') }] });
    // Another engineer's ticket is left out before its fields are read.
    expect(await poll([{ ...noSubject, assigneeId: '9000000000000000099' }])).toEqual({ tickets: [] });
    // A history without content is none, so the ticket enters scope at its creation.
    expect(await poll([{ ...row, createdTime: '2026-09-01T00:00:00Z' }], { empty: true })).toMatchObject({ tickets: [{ sourceKey: '91', enteredAt: Date.parse('2026-09-01T00:00:00Z') }] });
  });

  it('reads the teams once per six hours', async () => {
    let now = 0;
    const get = desk();
    const source = new ZohoSource(CONFIG, get, () => now);

    await source.poll();
    now = TEAMS_TTL_MS - 1;
    await source.poll();
    now = TEAMS_TTL_MS;
    await source.poll();

    expect(get.mock.calls.filter(([path]) => path === '/teams')).toHaveLength(2);
  });
});

describe('ZohoSource.classify', () => {
  it('tells mine, none, pool and other apart, with only pool teams and automations leaving a ticket in the pool', () => {
    const source = new ZohoSource({ ...CONFIG, poolTeams: ['Helpdesk'] }, desk());
    const teamOf = new Map([['111', ['Helpdesk']], ['333', ['Development']]]);

    expect([SELF, null, '', '8000000000000000002', '111', '222', '333'].map((id) => source.classify(id, teamOf))).toEqual(['mine', 'none', 'none', 'pool', 'pool', 'other', 'other']);
  });
});

describe('ZohoSource.context', () => {
  const ticket = (sourceId: string | null): Ticket => ({ id: 1, source: 'zoho', sourceKey: '900007', ref: '#900007', number: '', repo: '', sourceId, title: 'Ticket 900007', url: '', assigned: true, pool: false, snoozed: false, snoozedUntil: null, sortAt: null, arrivedAt: null, lastPolledAt: null, repoRoot: '', adhocKey: null, blockers: [] });

  it('formats the subject, fields, tier and owner history, and the conversation oldest first, clipping each text', async () => {
    const detail = fixture('ticket') as { id: string; ticketNumber: string; status: string };
    const result = await new ZohoSource(CONFIG, desk(), Date.now, 'zoho', findLinks).context(ticket(detail.id));
    const text = (result as { context: string }).context;
    const lines = text.split('\n');

    expect(lines.slice(0, 3)).toEqual([`Zoho Desk ticket #900007: Ticket ${detail.ticketNumber}`, `Status: ${detail.status}`, expect.stringMatching(/^Assignee: (pool )?agent \d{19}$/)]);
    expect(lines[3]).toBe('cf_queue: Support');
    expect(text).toContain('## Field history\n2026-10-02 16:43');
    expect(text).toContain('Queue General → Support');
    expect(text).toMatch(/Team \(none\) → (Helpdesk|Support|Engagement|Marketing|Onboarding)/);
    expect(text.match(/^### /gm)).toHaveLength(20);
    expect(text.indexOf('## Conversation, oldest first\n\n### Message from the customer by Customer 1, 2026-10-02 16:42')).toBeGreaterThan(0);
    expect(text).toContain('### Internal note by Agent');
    expect(text).not.toMatch(/<div>|<br>/);
    expect(text.match(/\[…\d+ characters omitted…\]/g)?.length).toBeGreaterThan(0);
    expect(result).toMatchObject({ links: [] });
  });

  it('links each distinct GitHub issue and pull request in the conversation, including one clipped out of the context (PRD R61)', async () => {
    const detail = fixture('ticket') as { id: string };
    const threads = fixture('links-threads') as { id: string }[];
    const get = desk({
      [`/tickets/${detail.id}/conversations?limit=100`]: { json: fixture('links-conversations') },
      ...Object.fromEntries(threads.map((thread) => [`/tickets/${detail.id}/threads/${thread.id}`, { json: thread }])),
    });
    const result = (await new ZohoSource(CONFIG, get, Date.now, 'zoho', findLinks).context(ticket(detail.id))) as { context: string; links: unknown };

    // The issue appears three times: as an href, as link text, and with a comment anchor. The help page, a file and a project are not links.
    expect(result.links).toEqual([
      { label: 'Issue #19515', target: 'https://github.com/acme/widgets/issues/19515', mentioned: true },
      { label: 'Pull request #19600', target: 'https://github.com/acme/widgets/pull/19600', mentioned: true },
      { label: 'Pull request #19601', target: 'https://github.com/acme/widgets/pull/19601', mentioned: true },
    ]);
    expect(result.context).not.toContain('19601');
  });

  it('reads a sparse ticket: no subject, an unassigned owner, missing names and a thread without its body', async () => {
    const get = vi.fn<DeskGet>(async (path) => {
      if (path === '/teams') return { json: fixture('teams') };
      if (path === '/tickets/77') return { json: { status: 'Open', assigneeId: null, cf: {} } };
      if (path === '/tickets/77/conversations?limit=100') {
        return { json: { data: [{ id: '5', type: 'thread', direction: 'out', summary: 'Short' }, { id: '6', type: 'comment', isPublic: true, commenter: { firstName: 'Ann', lastName: 'B' }, content: 'Hi' }] } };
      }
      if (path === '/tickets/77/history?limit=100') {
        return { json: [{ eventTime: '2026-10-01T10:00:00.000Z', changes: [{ field: 'Case Owner', oldValue: null, newValue: SELF }, { field: 'Priority', oldValue: 'Low', newValue: 'High' }] }] };
      }
      if (path === '/tickets/77/threads/5') return { json: {} };
      throw new Error(path);
    });
    const text = ((await new ZohoSource(CONFIG, get).context({ ...ticket('77'), title: 'Fallback title' })) as { context: string }).context;

    expect(text.split('\n').slice(0, 4)).toEqual(['Zoho Desk ticket #900007: Fallback title', 'Status: Open', 'Assignee: nobody', 'cf_queue: none']);
    expect(text).toContain('2026-10-01 10:00 Zoho: Case Owner (none) → you');
    expect(text).not.toContain('Priority');
    expect(text).toContain('### Public comment by Ann B, \nHi');
    expect(text).toContain('### Message to the customer by someone, \nShort');
  });

  it('reads no content and empty lists as no conversation and no history', async () => {
    const id = (fixture('ticket') as { id: string }).id;
    const context = async (conversations: DeskResult, history: DeskResult) =>
      ((await new ZohoSource(CONFIG, desk({ [`/tickets/${id}/conversations?limit=100`]: conversations, [`/tickets/${id}/history?limit=100`]: history })).context(ticket(id))) as { context: string }).context;

    for (const text of [await context({ empty: true }, { empty: true }), await context({ json: { data: [] } }, { json: [] })]) {
      expect(text).toMatch(/\nStatus: Open\n[\s\S]*## Conversation, oldest first$/);
      expect(text).not.toContain('## Field history');
    }
  });

  it('fails the context when a read lacks its list or object, or holds a malformed entry, naming what was wrong', async () => {
    const id = (fixture('ticket') as { id: string }).id;
    const thread = (fixture('conversations') as { data: { id: string; type: string }[] }).data.find((entry) => entry.type === 'thread')!.id;
    const context = (path: string, answer: DeskResult) => new ZohoSource(CONFIG, desk({ [path]: answer })).context(ticket(id));
    const detail = fixture('ticket') as Record<string, unknown>;
    const { status: _status, ...noStatus } = detail;
    const { cf: _cf, ...noCf } = detail;
    const cases: [string, DeskResult, string][] = [
      [`/tickets/${id}`, { empty: true }, `Zoho Desk returned ticket ${id} without its status, assignee or custom fields.`],
      [`/tickets/${id}`, { json: noStatus }, `Zoho Desk returned ticket ${id} without its status, assignee or custom fields.`],
      [`/tickets/${id}`, { json: noCf }, `Zoho Desk returned ticket ${id} without its status, assignee or custom fields.`],
      [`/tickets/${id}`, { json: { ...detail, assigneeId: {} } }, `Zoho Desk returned ticket ${id} without its status, assignee or custom fields.`],
      [`/tickets/${id}`, { json: { ...detail, subject: 7 } }, `Zoho Desk returned ticket ${id} with a malformed subject.`],
      [`/tickets/${id}/conversations?limit=100`, { json: {} }, `Zoho Desk returned the conversation of ticket ${id} without its list.`],
      [`/tickets/${id}/conversations?limit=100`, { json: null }, `Zoho Desk returned the conversation of ticket ${id} without its list.`],
      [`/tickets/${id}/conversations?limit=100`, { json: { data: [{ id: '1' }] } }, `Zoho Desk returned a conversation entry of ticket ${id} without its ID or type.`],
      [`/tickets/${id}/conversations?limit=100`, { json: { data: [null] } }, `Zoho Desk returned a conversation entry of ticket ${id} without its ID or type.`],
      [`/tickets/${id}/conversations?limit=100`, { json: { data: [{ id: '1', type: 'comment', isPublic: 'yes' }] } }, 'Zoho Desk returned conversation entry 1 with a malformed isPublic.'],
      [`/tickets/${id}/conversations?limit=100`, { json: { data: [{ id: '1', type: 'comment', commenter: 'Ada' }] } }, 'Zoho Desk returned conversation entry 1 with a malformed commenter.'],
      [`/tickets/${id}/conversations?limit=100`, { json: { data: [{ id: '1', type: 'comment', commenter: { name: 7 } }] } }, 'Zoho Desk returned conversation entry 1 with a malformed commenter.'],
      [`/tickets/${id}/conversations?limit=100`, { json: { data: [{ id: '1', type: 'thread', author: { firstName: ['Ada'] } }] } }, 'Zoho Desk returned conversation entry 1 with a malformed author.'],
      [`/tickets/${id}/history?limit=100`, { json: { data: [] } }, `Zoho Desk returned the history of ticket ${id} without its list.`],
      [`/tickets/${id}/history?limit=100`, { json: null }, `Zoho Desk returned the history of ticket ${id} without its list.`],
      [`/tickets/${id}/history?limit=100`, { json: [{ changes: [] }] }, `Zoho Desk returned a history event of ticket ${id} without its time.`],
      [`/tickets/${id}/history?limit=100`, { json: [{ eventTime: '2026-10-01T10:00:00.000Z', changes: 'Status' }] }, `Zoho Desk returned a history event of ticket ${id} with malformed changes.`],
      [`/tickets/${id}/history?limit=100`, { json: [{ eventTime: '2026-10-01T10:00:00.000Z', changes: [{ newValue: 'Open' }] }] }, `Zoho Desk returned a history event of ticket ${id} with malformed changes.`],
      [`/tickets/${id}/threads/${thread}`, { empty: true }, `Zoho Desk returned nothing for thread ${thread}.`],
      [`/tickets/${id}/threads/${thread}`, { json: { content: ['<div>Hi</div>'] } }, `Zoho Desk returned thread ${thread} with a malformed content.`],
      [`/tickets/${id}/threads/${thread}`, { json: { content: 'Hi', author: { lastName: 7 } } }, `Zoho Desk returned thread ${thread} with a malformed author.`],
      ['/teams', { json: {} }, 'Zoho Desk returned teams without their list.'],
    ];

    for (const [path, answer, error] of cases) {
      expect(await context(path, answer), path).toEqual({ error });
    }
  });

  it('fails without an internal ID or on a Desk error', async () => {
    const detail = fixture('ticket') as { id: string };

    expect(await new ZohoSource(CONFIG, desk()).context(ticket(null))).toEqual({ error: 'Zoho ticket 900007 has no internal ID.' });
    expect(await new ZohoSource(CONFIG, desk({ [`/tickets/${detail.id}`]: { error: 'Zoho Desk answered HTTP 404 for /tickets/1.' } })).context(ticket(detail.id))).toEqual({
      error: 'Zoho Desk answered HTTP 404 for /tickets/1.',
    });
  });
});

describe('stripHtml', () => {
  it('keeps text and line breaks', () => {
    expect(stripHtml('<div>Hi&nbsp;there</div><br><p>a &amp; b &lt;c&gt; &#39;d&#39; &#x41;</p>\n\n\n\nend')).toBe("Hi there\n\na & b <c> 'd' A\n\nend");
  });
});
