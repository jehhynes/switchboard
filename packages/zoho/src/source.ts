import { githubLinks } from '@switchboard/core';
import type { ContextResult, PolledTicket, PollResult, Source, Ticket } from '@switchboard/core';
import type { ZohoConfig } from './config.js';
import type { DeskGet, DeskResult } from './desk.js';
import { clip, stripHtml } from './text.js';

/** Each thread body and comment is clipped to this many characters, as GitHub's are. */
export const TEXT_LIMIT = 2_000;

/** How long the agent-to-teams map is trusted; team membership changes over months. */
export const TEAMS_TTL_MS = 6 * 60 * 60 * 1000;

const PAGE = 100;
/** History pages read for a scope change before falling back to the ticket's creation. */
const HISTORY_PAGES = 10;

/** Who holds a ticket. Only `other` is a claim by somebody else; a member of a pool team or an automation leaves it in the pool. */
export type AssigneeClass = 'mine' | 'none' | 'pool' | 'other';

interface SearchTicket {
  id: string;
  ticketNumber: string;
  subject: string;
  webUrl: string;
  createdTime?: string;
  /** Changes on any edit, so a ticket's scope entry is read again only when it changes. */
  modifiedTime?: string;
  status?: string;
  /** When the customer last wrote, or null after an agent replied. */
  customerResponseTime?: string | null;
  assigneeId: string | null;
  cf?: Record<string, string | null>;
  /** Set on a ticket in the trash, which a read by ID still returns with its last status. */
  isTrashed?: boolean;
  isDeleted?: boolean;
}

interface Team {
  id: string;
  name: string;
  agents?: unknown[];
  derivedAgents?: unknown[];
}

interface Person {
  name?: string;
  firstName?: string;
  lastName?: string;
  type?: string;
}

interface ConversationEntry {
  id: string;
  type: string;
  createdTime?: string;
  commentedTime?: string;
  isPublic?: boolean;
  content?: string;
  commenter?: Person;
  author?: Person;
  direction?: string;
  summary?: string;
}

interface Thread {
  content?: string;
  summary?: string;
  createdTime?: string;
  direction?: string;
  author?: Person;
}

interface HistoryEvent {
  eventTime: string;
  agentName?: string;
  changes?: { field: string; oldValue?: unknown; newValue?: unknown }[];
}

function nameOf(person: Person | undefined): string {
  if (person === undefined) {
    return 'someone';
  }

  return person.name || [person.firstName, person.lastName].filter(Boolean).join(' ') || 'someone';
}

function json(result: DeskResult): unknown {
  if ('error' in result) {
    throw new DeskError(result.error);
  }

  return 'empty' in result ? null : result.json;
}

class DeskError extends Error {}

const UNEXPECTED = 'Zoho Desk returned an unexpected response.';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export class ZohoSource implements Source {
  private teams: { teamOf: Map<string, string[]>; names: Map<string, string>; until: number } | null = null;
  /** Each ticket's scope entry, by ticket ID, with the modifiedTime it was read at. */
  private entered = new Map<string, { modifiedTime: string; at: number | null }>();

  constructor(
    private readonly config: ZohoConfig,
    private readonly get: DeskGet,
    private readonly now: () => number = Date.now,
    readonly name = 'zoho',
  ) {}

  /**
   * Reads the Open tickets in scope, filtered by the search (mechanics M46): yours are assigned, unclaimed ones are the pool (PRD R46, R47).
   * A current ticket this search omits is read on its own and kept while it is still Open and in scope. A failed team read, and a search or
   * read without the fields that decide scope, fails the poll (PRD R88).
   */
  async poll(current: readonly Ticket[] = []): Promise<PollResult> {
    try {
      const teamOf = await this.teamMap();
      const rows = await this.search();

      if (rows === null) {
        return { error: `More than ${this.config.maxPages} pages of Open tickets in scope; raise sources.${this.name}.maxPages.` };
      }

      const found = new Set(rows.map((row) => String(row.id)));

      for (const id of current.map((ticket) => ticket.sourceId).filter((id) => id !== null)) {
        if (!found.has(id)) {
          const ticket = await this.stillListed(id);

          if (ticket !== null) {
            rows.push(ticket);
          }
        }
      }

      const tickets: PolledTicket[] = [];

      for (const ticket of rows.filter((row) => this.inScope(row))) {
        const holder = this.classify(ticket.assigneeId, teamOf);

        // Another engineer's ticket is neither assigned nor in the pool, so it is left out.
        if (holder !== 'other') {
          tickets.push(await this.polled(ticket, holder));
        }
      }

      const kept = new Set(tickets.map((ticket) => ticket.sourceId));

      for (const id of this.entered.keys()) {
        if (!kept.has(id)) {
          this.entered.delete(id);
        }
      }

      return { tickets };
    } catch (error) {
      return { error: error instanceof DeskError ? error.message : UNEXPECTED };
    }
  }

  /** Every Open ticket with the scope value, oldest first; null past maxPages. */
  private async search(): Promise<SearchTicket[] | null> {
    const filter = encodeURIComponent(`${this.config.scopeField}:${this.config.scopeValue}`);
    const rows: SearchTicket[] = [];

    for (let page = 0; page < this.config.maxPages; page++) {
      const result = await this.get(`/tickets/search?status=Open&customField1=${filter}&sortBy=createdTime&limit=${PAGE}&from=${page * PAGE}`);

      // Desk answers a search without matches with no content (204).
      if ('empty' in result) {
        return rows;
      }

      const body = json(result);
      const data = isRecord(body) ? body.data : undefined;

      if (!Array.isArray(data)) {
        throw new DeskError(UNEXPECTED);
      }

      rows.push(...data.map((row) => this.scoped(row)));

      if (data.length < PAGE) {
        return rows;
      }
    }

    return null;
  }

  /** The ticket when it is still Open and in scope, read by its ID; null when it is not, is in the trash, or no longer exists. */
  private async stillListed(id: string): Promise<SearchTicket | null> {
    const result = await this.get(`/tickets/${encodeURIComponent(id)}`);

    if ('error' in result && result.status === 404) {
      return null;
    }

    const body = json(result);

    if (body === null) {
      throw new DeskError(UNEXPECTED);
    }

    if (isRecord(body) && (body.isTrashed === true || body.isDeleted === true)) {
      return null;
    }

    const ticket = this.scoped(body);

    if (typeof ticket.status !== 'string') {
      throw new DeskError(`Zoho Desk returned ticket ${id} without its status.`);
    }

    return ticket.status === 'Open' && this.inScope(ticket) ? ticket : null;
  }

  /** The ticket when it has the fields that decide scope (PRD R88): its ID, its assignee and its scope field, the last two null when unset. */
  private scoped(value: unknown): SearchTicket {
    const field = this.config.scopeField;
    const scope = isRecord(value) && isRecord(value.cf) ? value.cf[field] : undefined;

    if (!isRecord(value) || !['string', 'number'].includes(typeof value.id) || !(value.assigneeId === null || ['string', 'number'].includes(typeof value.assigneeId)) || !(scope === null || typeof scope === 'string')) {
      throw new DeskError(`Zoho Desk returned a ticket without its ID, assignee or ${field}.`);
    }

    return value as unknown as SearchTicket;
  }

  private inScope(ticket: SearchTicket): boolean {
    return ticket.cf?.[this.config.scopeField] === this.config.scopeValue;
  }

  private async polled(ticket: SearchTicket, holder: AssigneeClass): Promise<PolledTicket> {
    // The customer has waited since their last message; a ticket without one falls back to its creation.
    const waiting = Date.parse(ticket.customerResponseTime ?? ticket.createdTime ?? '');

    return {
      sourceKey: String(ticket.ticketNumber),
      ref: `#${ticket.ticketNumber}`,
      sourceId: String(ticket.id),
      title: ticket.subject,
      url: ticket.webUrl,
      assigned: holder === 'mine',
      pool: holder === 'none' || holder === 'pool',
      sortAt: Number.isNaN(waiting) ? null : waiting,
      repo: '',
      enteredAt: await this.enteredScope(ticket),
    };
  }

  /**
   * When the ticket last entered scope (PRD R27): the later of its last change of the scope field to the scope value and its last change to
   * its current Open status, such as back from a deferral. A history that ends without either gives its creation; one longer than 1,000
   * events gives null, so Switchboard keeps the time it has.
   */
  private async enteredScope(ticket: SearchTicket): Promise<number | null> {
    const cached = this.entered.get(ticket.id);

    if (cached !== undefined && ticket.modifiedTime !== undefined && cached.modifiedTime === ticket.modifiedTime) {
      return cached.at;
    }

    const status = ticket.status ?? 'Open';
    const entersScope = (event: HistoryEvent) =>
      (event.changes ?? []).some((change) => (this.config.scopeHistoryField !== '' && change.field === this.config.scopeHistoryField && change.newValue === this.config.scopeValue) || (change.field === 'Status' && change.newValue === status));
    const created = Date.parse(ticket.createdTime ?? '');
    let at: number | null = null;

    // History comes newest first, so the first page with a scope change holds the latest one.
    for (let page = 0; page < HISTORY_PAGES; page++) {
      const events = (json(await this.get(`/tickets/${encodeURIComponent(ticket.id)}/history?from=${page * PAGE + 1}&limit=${PAGE}`)) as HistoryEvent[] | null) ?? [];
      const times = events.filter(entersScope).map((event) => Date.parse(event.eventTime)).filter((time) => !Number.isNaN(time));

      if (times.length > 0) {
        at = Math.max(...times);
        break;
      }

      if (events.length < PAGE) {
        at = Number.isNaN(created) ? null : created;
        break;
      }
    }

    if (ticket.modifiedTime !== undefined) {
      this.entered.set(ticket.id, { modifiedTime: ticket.modifiedTime, at });
    }

    return at;
  }

  async context(ticket: Ticket): Promise<ContextResult> {
    if (ticket.sourceId === null) {
      return { error: `Zoho ticket ${ticket.sourceKey} has no internal ID.` };
    }

    try {
      await this.teamMap();

      const id = encodeURIComponent(ticket.sourceId);
      const detail = json(await this.get(`/tickets/${id}`)) as { subject?: string; status?: string; cf?: Record<string, string | null>; assigneeId?: string | null } | null;
      const conversations = (json(await this.get(`/tickets/${id}/conversations?limit=100`)) as { data?: ConversationEntry[] } | null)?.data ?? [];
      const history = (json(await this.get(`/tickets/${id}/history?limit=100`)) as HistoryEvent[] | null) ?? [];
      const lines = [
        `Zoho Desk ticket #${ticket.sourceKey}: ${detail?.subject ?? ticket.title}`,
        `Status: ${detail?.status ?? 'unknown'}`,
        `Assignee: ${this.ownerLabel(detail?.assigneeId ?? null)}`,
        ...this.config.contextFields.map((field) => `${field}: ${detail?.cf?.[field] ?? 'none'}`),
      ];
      const moves = history
        .flatMap((event) => (event.changes ?? []).filter((change) => this.config.historyFields.includes(change.field)).map((change) => ({ event, change })))
        .map(({ event, change }) => `${event.eventTime.slice(0, 16).replace('T', ' ')} ${event.agentName ?? 'Zoho'}: ${change.field} ${this.value(change.field, change.oldValue)} → ${this.value(change.field, change.newValue)}`)
        .reverse();

      if (moves.length > 0) {
        lines.push('', '## Field history', ...moves);
      }

      lines.push('', '## Conversation, oldest first');

      // Links come from the unclipped HTML, so a clip cannot shorten a URL and a link's href counts.
      const bodies = [lines.join('\n')];

      for (const entry of [...conversations].reverse()) {
        const { heading, body } = await this.entry(id, entry);

        lines.push('', heading, clip(stripHtml(body), TEXT_LIMIT));
        bodies.push(body);
      }

      return { context: lines.join('\n'), links: githubLinks(bodies) };
    } catch (error) {
      return { error: error instanceof DeskError ? error.message : UNEXPECTED };
    }
  }

  /** Zoho worktrees are not named by ticket, so none is linked by branch name. */
  keyOfBranch(): string | null {
    return null;
  }

  /** Who holds the ticket: you, nobody, a pool team member or automation, or somebody else. */
  classify(assigneeId: string | null, teamOf: Map<string, string[]>): AssigneeClass {
    if (assigneeId === null || assigneeId === '') {
      return 'none';
    }

    const id = String(assigneeId);

    if (id === this.config.agentId) {
      return 'mine';
    }

    if (this.config.automationAgentIds.includes(id)) {
      return 'pool';
    }

    return (teamOf.get(id) ?? []).some((team) => this.config.poolTeams.includes(team)) ? 'pool' : 'other';
  }

  private async teamMap(): Promise<Map<string, string[]>> {
    if (this.teams !== null && this.now() < this.teams.until) {
      return this.teams.teamOf;
    }

    const body = json(await this.get('/teams')) as { teams?: Team[] } | null;
    const teams = body?.teams ?? [];

    if (teams.length === 0 && this.config.poolTeams.length > 0) {
      throw new DeskError(`Zoho Desk returned no teams, so sources.${this.name}.poolTeams cannot be matched.`);
    }

    const teamOf = new Map<string, string[]>();
    const names = new Map(teams.map((team) => [String(team.id), team.name]));

    for (const team of teams) {
      for (const member of [...(team.agents ?? []), ...(team.derivedAgents ?? [])]) {
        const id = typeof member === 'object' && member !== null ? String((member as { id?: unknown }).id ?? '') : String(member);

        if (id !== '' && !teamOf.get(id)?.includes(team.name)) {
          teamOf.set(id, [...(teamOf.get(id) ?? []), team.name]);
        }
      }
    }

    this.teams = { teamOf, names, until: this.now() + TEAMS_TTL_MS };

    return teamOf;
  }

  private ownerLabel(id: string | null): string {
    if (id === null || id === '') {
      return 'nobody';
    }

    const kind = this.classify(id, this.teams?.teamOf ?? new Map());

    return kind === 'mine' ? 'you' : kind === 'pool' ? `pool agent ${id}` : `agent ${id}`;
  }

  private value(field: string, value: unknown): string {
    if (value === null || value === undefined || value === '') {
      return '(none)';
    }

    if (field === 'Team') {
      return this.teams?.names.get(String(value)) ?? `team ${String(value)}`;
    }

    return field === 'Case Owner' ? this.ownerLabel(String(value)) : String(value);
  }

  /** An entry's heading and its HTML body. */
  private async entry(id: string, entry: ConversationEntry): Promise<{ heading: string; body: string }> {
    if (entry.type === 'comment') {
      const when = (entry.commentedTime ?? '').slice(0, 16).replace('T', ' ');

      return { heading: `### ${entry.isPublic === true ? 'Public comment' : 'Internal note'} by ${nameOf(entry.commenter)}, ${when}`, body: entry.content ?? '' };
    }

    // The conversation list omits thread bodies; each thread is read on its own.
    const thread = json(await this.get(`/tickets/${id}/threads/${encodeURIComponent(entry.id)}`)) as Thread | null;
    const when = (thread?.createdTime ?? entry.createdTime ?? '').slice(0, 16).replace('T', ' ');
    const direction = (thread?.direction ?? entry.direction) === 'in' ? 'from the customer' : 'to the customer';

    return { heading: `### Message ${direction} by ${nameOf(thread?.author ?? entry.author)}, ${when}`, body: thread?.content ?? thread?.summary ?? entry.summary ?? '' };
  }
}
