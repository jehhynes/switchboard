import type { ProviderDeclarations, ProviderSessionView } from '@volant/domain/contract/provider';
import type { Approval, Comment, Link, Provider, QueueWait, Session, Ticket, Triage, WorkItem, Worktree } from '@volant/domain/model';
import type { ConversationState } from '@volant/domain/conversation/conversation';
import type { Playbook } from '@volant/domain/settings/playbook';
import type { RepoEntry, Settings } from '@volant/domain/settings/settings';
import type { Store } from '../db/store.js';
import type { ProviderDescriptor } from '@volant/shared/routes/newSessionRoutes';
import type { LinkState, SourceIcon } from '@volant/shared/routes/listHeaderRoutes';
/**
 * The snapshot every window and the read model are built from: a pure projection of the store and the runtime's
 * inputs, so the server can build it in a worker thread with its own read-only connection and keep its main thread free.
 */
import { builtInSource } from '@volant/domain/sources/builtInSources';
import { effectiveFocus } from '@volant/domain/transitions/focus';
import { defaultRepository, ticketRepository } from '@volant/domain/git/repo';
import type { TicketRepository } from '@volant/domain/git/repo';
import { itemProvider, queueWaits } from '@volant/domain/transitions/starts';
import { playbookChoices, taskPlaybook } from '@volant/domain/settings/playbook';
import { queueRecords } from '../transitions/startsStore.js';
import { reopenRefusal } from '@volant/domain/transitions/workItemCommands';
import { sessionViewOf } from '@volant/domain/providers/provider';
import type { HeldSession } from '@volant/shared/routes/controlRoutes';
import type { HolderState } from '../sessions/held.js';
import { doneSince } from './rows.js';
import type { KeyLabels, RepoKeys } from './rows.js';

/** What the runtime holds in memory that a snapshot shows; structured-cloneable, so a worker can take it as one message. */
export interface SnapshotInputs {
  settings: Settings;
  playbooks: Array<[string, Playbook]>;
  settingsError: string | null;
  playbookErrors: Array<{ name: string; error: string }>;
  /** Whether this server moved settings.json's repo roots into `repos`. */
  reposMoved?: boolean;
  /** Sources the operator turned on. */
  enabled: string[];
  /** Sources being polled. */
  sources: string[];
  held: HeldSession[];
  /** The terminal holder's build and restart; null with no holder connected and no restart. */
  holder: HolderState | null;
  /** The pids the resume guard last found per session. */
  guarded: Array<[string, number[]]>;
  /** The ended sessions the server is resuming now, which Stop ends. */
  resuming: string[];
  nodeError: string | null;
  hookErrors: Record<string, string | null>;
  sourceErrors: Record<string, string>;
  /** Each `repos` entry's real folder by name, for the entries whose folder exists (`ticketRepository`). */
  repoFolders?: Record<string, string>;
  /** Each source kind's plugin label. */
  kinds: Record<string, { label: string; icon?: SourceIcon }>;
  /** The registered source kinds' key labels (`keyLabelsOf`). */
  keyLabels: KeyLabels;
  /** The registered providers, in display order. */
  providers: ProviderDescriptor[];
  now: number;
  configDir: string;
  /** Each shown pull request's and issue's state on its host, by its link's canonical key, as last read; absent where none is read. */
  linkStates?: Array<[string, LinkState]>;
}

/** A session as rows and the read model show it, with its provider's view of it. */
export type ShownSession = Session & { view: ProviderSessionView };

export interface WorkItemView extends WorkItem {
  ticket: Ticket;
  /** The approval its session reported, or null. */
  approval: Approval | null;
  /** The work item's newest state, which line 3 of its row shows; null with none. */
  state: ConversationState | null;
  /** The latest triage, which may still be running. */
  triage: Triage | null;
  /** The URL an item window opens: the latest successful triage's focus, else the ticket's URL. */
  focus: string | null;
  sessions: ShownSession[];
  worktree: Worktree | null;
  links: Link[];
  /** The operator's comments, oldest first. */
  comments: Comment[];
  /** Earlier started work items for the same ticket with the same playbook or one it is a return of; above 0 the list marks the work item Returned. */
  returned: number;
  /** The ad-hoc work item an earlier server moved onto this ticket: its first work item, because an ad-hoc ticket has one. */
  moved: boolean;
  /** The playbook's `approvalSends`: Approve sends the work. */
  approvalSends: boolean;
  /** What keeps a queued work item from starting; empty for every other status. */
  waits: QueueWait[];
  /** The operator can reopen it. */
  reopenable: boolean;
  /** The playbooks Start with guidance… offers an `unstarted` work item, its own among them; empty otherwise. */
  playbookChoices: string[];
  /** Each registered provider's label by ID, for the texts that name a provider. */
  providerLabels: Readonly<Record<string, string>>;
  /** The latest session's provider, else the one its next session starts in. */
  latestProvider: Provider;
  /** Who continues its latest session after a usage limit that session's CLI waits for itself (`ProviderSessionView.limitContinues`). */
  limitContinues: string | null;
  /** The pids that last kept the latest session, an ended Code Mode session, from resuming, which Stop ends; absent otherwise. */
  leftovers?: number[];
  /** The server is resuming the latest session, an ended one, which Stop ends; absent otherwise. */
  resuming?: true;
  /** The repository its work is in (`ticketRepository`), which line 2 names; null when not known. */
  repository: TicketRepository | null;
}

/** A pool ticket the operator may pick, with its pool triage. */
export interface PoolView {
  ticket: Ticket;
  triage: Triage | null;
  /** The URL a click on its row opens. */
  focus: string | null;
  /** The ticket's links, such as a GitHub issue its thread names. */
  links: Link[];
  /** Started done work items for the ticket with the latest triage's playbook or one it is a return of; above 0 the list marks it Returned. */
  returned: number;
  /** The playbooks Start with guidance… offers, the triage's among them. */
  playbookChoices: string[];
  /** The repository its work would be in (`ticketRepository`), which line 2 names; null when not known. */
  repository: TicketRepository | null;
}

/** Everything a window and the read model show, sent whole on each change. */
export interface Snapshot {
  workItems: WorkItemView[];
  /** Oldest first by the source's sort time; the list orders it with the unstarted work items. */
  pool: PoolView[];
  playbooks: { name: string; description: string }[];
  /** The repositories in settings, which New session offers in this order. */
  repos: RepoEntry[];
  /** The schedules Run now offers, in settings order. */
  schedules: { name: string; playbook: string }[];
  /** `sessions.autoStart`: whether work from triage or a schedule queues by itself. */
  autoStart: boolean;
  /** Sources being polled. */
  sources: string[];
  /** The registered providers, in display order. */
  providers: ProviderDescriptor[];
  /** Every configured source but ad-hoc with its plugin, for the operator's source filter. */
  sourceStates: { name: string; kind: string; label: string; icon?: SourceIcon; enabled: boolean }[];
  /** Each configured source's playbook namespace, which names a triage in progress, such as `dev:triage`. */
  namespaces: Record<string, string>;
  /** The folder holding settings.json. */
  configDir: string;
  errors: { settings: string | null; playbooks: string[]; hooks: string | null; sources: Record<string, string> };
  /** How rows shorten other repositories' keys. */
  repoKeys: RepoKeys;
  /** `primaryRepo`: the repository rows never name; empty for none. */
  primaryRepo: string;
  /** Each repository Volant Code knows, `owner/name`, by the name rows show for it (`repoNamesOf`). */
  repoNames: Record<string, string>;
  /** The terminal holder's sessions joined with the store, orphans first; absent when it holds none. */
  held?: HeldSession[];
  /** The terminal holder's build against the installed one, and its last restart; absent with no holder connected and no restart. */
  holder?: HolderState;
  /** Linked pull requests' and issues' states by their link's canonical key; absent with none read. */
  linkStates?: Record<string, LinkState>;
  /** This server moved settings.json's repo roots into `repos`; absent otherwise. */
  reposMoved?: true;
}


/**
 * Each source's key label and default repository and label, and each other repository's short name: its label, else its name when no other
 * owner shares it.
 */
export function repoKeysOf(settings: Settings, stored: Readonly<Record<string, readonly string[]>>, keyLabels: KeyLabels): RepoKeys {
  const labels: Record<string, string> = {};

  for (const source of Object.values(settings.sources)) {
    for (const { repository, label } of source.identity?.labels ?? []) {
      labels[repository] = label;
    }
  }

  const repos = [...new Set([...Object.keys(labels), ...Object.values(stored).flat()])];
  const nameOf = (repo: string) => repo.slice(repo.indexOf('/') + 1);
  const count = (name: string) => repos.filter((repo) => nameOf(repo) === name).length;
  const prefixes = Object.fromEntries(repos.flatMap((repo) => (labels[repo] !== undefined ? [[repo, labels[repo]]] : count(nameOf(repo)) === 1 ? [[repo, nameOf(repo)]] : [])));

  return { labels: keyLabels, defaultRepositories: Object.fromEntries(Object.entries(settings.sources).map(([name, source]) => [name, defaultRepository(source)])), prefixes };
}


/**
 * Each repository Volant Code knows, by the name rows show for it: its name without its owner, or `owner/name` where another known repository
 * has the same name. It knows the `repos` entries, the stored tickets' repositories, and each source's default and labelled repositories.
 */
export function repoNamesOf(settings: Pick<Settings, 'repos' | 'sources'>, stored: Readonly<Record<string, readonly string[]>>): Record<string, string> {
  const declared = Object.values(settings.sources).flatMap((source) => [defaultRepository(source), ...(source.identity?.labels ?? []).map((label) => label.repository)]);
  const repos = [...new Set([...settings.repos.map((entry) => entry.name), ...Object.values(stored).flat(), ...declared])].filter((repo) => repo !== '');
  const nameOf = (repo: string) => repo.slice(repo.lastIndexOf('/') + 1);
  const count = new Map<string, number>();

  for (const repo of repos) {
    count.set(nameOf(repo), (count.get(nameOf(repo)) ?? 0) + 1);
  }

  return Object.fromEntries(repos.map((repo) => [repo, count.get(nameOf(repo))! > 1 ? repo : nameOf(repo)]));
}

/** A session as the page gets it: without its last process tree or its provider's record, which only the server and its provider read. */
function shown({ lastTree: _lastTree, providerRecord: _record, ...session }: Session): Omit<Session, 'lastTree' | 'providerRecord'> {
  return session;
}

/**
 * The views of `items` and the pool entries of `pool` as the snapshot shows them, each record they read loaded once for all of them;
 * the list's search further back builds older Done rows with it too.
 */
export function workItemViews(store: Store, inputs: SnapshotInputs, providers: ProviderDeclarations, items: readonly WorkItem[], pool: readonly Ticket[] = [], defect?: (reason: string) => void): { views: WorkItemView[]; pool: PoolView[] } {
  const { settings } = inputs;
  const playbooks = new Map(inputs.playbooks);
  const guarded = new Map(inputs.guarded);
  const resuming = new Set(inputs.resuming);
  const providerLabels = Object.fromEntries(inputs.providers.map(({ id, label }) => [id, label]));
  const ids = items.map((item) => item.id);
  const records = store.work.listRecords(ids, [...new Set([...items.map((item) => item.ticketId), ...pool.map((ticket) => ticket.id)])]);
  const tickets = new Map(records.tickets.map((ticket) => [ticket.id, ticket]));
  const ticketItems = groupBy(records.ticketItems, (item) => item.ticketId);
  const started = store.sessions.startedAmong(records.ticketItems.map((item) => item.id));
  const sessions = groupBy(store.sessions.sessionsAmong(ids), (session) => session.workItemId);
  const states = new Map(store.conversations.workItemStatesAmong(ids).map((state) => [state.workItemId, state]));
  const triages = groupBy(records.triages, (triage) => triage.workItemId);
  const poolTriages = groupBy(records.triages.filter((triage) => triage.workItemId === null), (triage) => triage.ticketId);
  const worktrees = new Map(records.worktrees.map((worktree) => [worktree.ticketId, worktree]));
  const links = groupBy(records.links, (link) => link.ticketId);
  const comments = groupBy(records.comments, (comment) => comment.workItemId);
  const approvals = new Map(records.approvals.map((approval) => [approval.workItemId, approval]));
  const leftoversOf = (latest: Session | undefined): { leftovers?: number[] } => {
    const pids = latest === undefined ? undefined : guarded.get(latest.id);

    return pids === undefined || latest?.state !== 'ended' || (latest.lastTree?.length ?? 0) === 0 ? {} : { leftovers: pids };
  };
  // Returned counts earlier work items with the same playbook, or one it is a return of, that started a session.
  const returned = (others: WorkItem[], playbook: string | null, ticket: Ticket) => {
    // A schedule's runs repeat by design, so they are not returns.
    if (playbook === null || builtInSource(ticket.source)?.scheduledRuns === true) {
      return 0;
    }

    const counted = new Set([playbook, ...(taskPlaybook(playbooks, playbook)?.returnOf ?? [])]);

    return others.filter((item) => item.playbook !== null && counted.has(item.playbook) && started.has(item.id)).length;
  };
  const queue = queueRecords(store, settings.sessions.concurrency);
  const view = (item: WorkItem): WorkItemView => {
    const ticket = tickets.get(item.ticketId)!;
    const own = triages.get(item.id) ?? [];
    const stored = sessions.get(item.id) ?? [];
    const siblings = ticketItems.get(item.ticketId) ?? [];
    const provider = stored.at(-1)?.provider ?? itemProvider(settings, playbooks, item);
    const sessionViews = stored.map((session) => ({ ...shown(session), view: sessionViewOf(providers, session, defect) }));

    return {
      ...item,
      ticket,
      approval: approvals.get(item.id) ?? null,
      triage: own.at(-1) ?? null,
      state: states.get(item.id) ?? null,
      focus: effectiveFocus(own, ticket.url),
      sessions: sessionViews,
      ...leftoversOf(stored.at(-1)),
      ...(stored.at(-1)?.state === 'ended' && resuming.has(stored.at(-1)!.id) ? { resuming: true as const } : {}),
      worktree: worktrees.get(item.ticketId) ?? null,
      links: links.get(item.ticketId) ?? [],
      comments: comments.get(item.id) ?? [],
      returned: returned(siblings.filter((other) => other.id < item.id), item.playbook, ticket),
      moved: ticket.adhocKey !== null && siblings[0]?.id === item.id,
      approvalSends: taskPlaybook(playbooks, item.playbook)?.approvalSends === true,
      waits: item.status === 'queued' ? queueWaits(queue, { ...item, ticket, provider: itemProvider(settings, playbooks, item) }, inputs.now) : [],
      reopenable: reopenRefusal(item, siblings, ticket) === null,
      playbookChoices: item.status === 'unstarted' ? playbookChoices(item.playbook, ticket.source, playbooks) : [],
      providerLabels,
      latestProvider: provider,
      limitContinues: sessionViews.at(-1)?.view.limitContinues ?? null,
      repository: ticketRepository(settings, ticket, inputs.repoFolders),
    };
  };

  return {
    views: items.map(view),
    pool: pool.map((ticket) => {
      const triagesOf = poolTriages.get(ticket.id) ?? [];
      const triage = triagesOf.at(-1) ?? null;

      return { ticket, triage, focus: effectiveFocus(triagesOf, ticket.url), links: links.get(ticket.id) ?? [], returned: returned(ticketItems.get(ticket.id) ?? [], triage?.playbook ?? null, ticket), playbookChoices: playbookChoices(triage?.playbook ?? null, ticket.source, playbooks), repository: ticketRepository(settings, ticket, inputs.repoFolders) };
    }),
  };
}

function groupBy<T, K>(values: readonly T[], key: (value: T) => K): Map<K, T[]> {
  const groups = new Map<K, T[]>();

  for (const value of values) {
    groups.set(key(value), [...(groups.get(key(value)) ?? []), value]);
  }

  return groups;
}

/**
 * The snapshot of `store` and `inputs`, with each session as its provider among `providers` shows it; `defect` hears why a provider's view of
 * a session does not match its declared modes.
 */
export function buildSnapshot(store: Store, inputs: SnapshotInputs, providers: ProviderDeclarations, defect?: (reason: string) => void): Snapshot {
  const { settings, settingsError, playbookErrors } = inputs;
  const playbooks = new Map(inputs.playbooks);
  const enabled = new Set(inputs.enabled);
  const sources = new Set(inputs.sources);
  const items = store.work.workItems(doneSince(inputs.now));
  // Every work item not done is read, so a pool ticket with one shows as that work item instead.
  const open = new Set(items.filter((item) => item.status !== 'done').map((item) => item.ticketId));
  // A disabled source's pool is not read, so its tickets are not shown.
  const views = workItemViews(store, inputs, providers, items, store.work.poolTickets().filter((ticket) => sources.has(ticket.source) && !open.has(ticket.id)), defect);
  const held = inputs.held;
  const stored = store.work.reposBySource();

  return {
    workItems: views.views,
    pool: views.pool,
    playbooks: [...playbooks.values()].filter((playbook) => playbook.kind === 'task').map(({ name, description }) => ({ name, description })),
    repos: settings.repos.map(({ name, folder }) => ({ name, folder })),
    schedules: Object.entries(settings.schedules).map(([name, schedule]) => ({ name, playbook: schedule.playbook })),
    autoStart: settings.sessions.autoStart,
    sources: [...sources],
    providers: inputs.providers,
    sourceStates: Object.entries(settings.sources).map(([name, source]) => ({ name, kind: source.kind, label: inputs.kinds[source.kind]?.label ?? source.kind, ...(inputs.kinds[source.kind]?.icon === undefined ? {} : { icon: inputs.kinds[source.kind]!.icon }), enabled: enabled.has(name) })),
    namespaces: Object.fromEntries(Object.entries(settings.sources).map(([name, source]) => [name, source.namespace])),
    configDir: inputs.configDir,
    errors: {
      settings: settingsError,
      playbooks: playbookErrors.map((entry) => `${entry.name}: ${entry.error}`),
      hooks: [inputs.nodeError, ...inputs.providers.map(({ id }) => inputs.hookErrors[id] ?? null)].filter((error) => error !== null).join(' ') || null,
      sources: { ...inputs.sourceErrors },
    },
    repoKeys: repoKeysOf(settings, stored, inputs.keyLabels),
    primaryRepo: settings.primaryRepo,
    repoNames: repoNamesOf(settings, stored),
    ...(held.length > 0 ? { held } : {}),
    ...(inputs.holder === null ? {} : { holder: inputs.holder }),
    ...(inputs.linkStates === undefined || inputs.linkStates.length === 0 ? {} : { linkStates: Object.fromEntries(inputs.linkStates) }),
    ...(inputs.reposMoved === true ? { reposMoved: true as const } : {}),
  };
}

