import type { ProviderDeclarations, ProviderDescriptor, ProviderSessionView, SourceIcon } from '@switchboard/core';
/**
 * The snapshot every window and the list view are built from (architecture.md § Hub lifecycle): a pure projection of the store and the runtime's
 * inputs, so the hub can build it in a worker thread with its own read-only connection and keep its main thread free.
 */
import type { Approval, Comment, ConversationState, Link, Paste, Playbook, Provider, PullRequestStatus, QueueWait, Session, Settings, Store, Ticket, Triage, WorkItem, Worktree } from '@switchboard/core';
import { effectiveFocus, homeRepo, itemProvider, playbookChoices, queuedItem, queueRecords, queueWaits, reopenRefusal, repoRoots, SCHEDULE_SOURCE, ADHOC_SOURCE, sessionViewOf } from '@switchboard/core';
import type { HeldSession, HolderState } from '../sessions/held.js';
import { doneSince } from './rows.js';
import type { RepoKeys } from './rows.js';

/** What the runtime holds in memory that a snapshot shows; structured-cloneable, so a worker can take it as one message. */
export interface SnapshotInputs {
  settings: Settings;
  playbooks: Array<[string, Playbook]>;
  settingsError: string | null;
  playbookErrors: Array<{ name: string; error: string }>;
  /** Sources the operator turned on. */
  enabled: string[];
  /** Sources being polled. */
  sources: string[];
  held: HeldSession[];
  /** The terminal holder's build and restart; null with no holder connected and no restart. */
  holder: HolderState | null;
  /** The pids the resume guard last found per session (PRD R95). */
  guarded: Array<[string, number[]]>;
  nodeError: string | null;
  hookErrors: Record<Provider, string | null>;
  sourceErrors: Record<string, string>;
  /** The pull requests of open work items, by their link's canonical key, as their code hosts last read them (PRD R92). */
  pullRequests: Record<string, PullRequestStatus>;
  /** Each source kind's plugin label. */
  kinds: Record<string, { label: string; icon?: SourceIcon }>;
  /** The registered providers, in display order. */
  providers: ProviderDescriptor[];
  now: number;
  configDir: string;
}

/** A session as rows and the list view show it, with its provider's view of it. */
export type ShownSession = Session & { view: ProviderSessionView };

export interface WorkItemView extends WorkItem {
  ticket: Ticket;
  /**
   * The VS Code window a hosted conversation an older hub stored was started from (architecture.md § Hosted conversations): an item window's
   * workspace file or a folder, compared by `hostKey`, which Open in VS Code opens, or a page key that names no window; null otherwise.
   */
  host: string | null;
  /** The approval its session reported, or null (PRD R23). */
  approval: Approval | null;
  /** The work item's newest state (architecture.md § States), which line 3 of its row shows; null with none. */
  state: ConversationState | null;
  /** The latest triage, which may still be running. */
  triage: Triage | null;
  /** The URL an item window opens: the latest successful triage's focus, else the ticket's URL (PRD R79). */
  focus: string | null;
  sessions: ShownSession[];
  worktree: Worktree | null;
  links: Link[];
  /** Drafted texts the operator copies into the source (PRD R60). */
  pastes: Paste[];
  /** The operator's comments, oldest first (PRD R87). */
  comments: Comment[];
  /** Earlier started work items for the same ticket with the same playbook or one it is a return of; above 0 the list marks the work item Returned (PRD R51). */
  returned: number;
  /** The ticket of the work item whose session reported this one as a task (PRD R68). */
  parent: Ticket | null;
  /** The ad-hoc work item a ticket report moved onto this ticket: its first work item, because an ad-hoc ticket has one (PRD R83). */
  moved: boolean;
  /** The playbook's `approvalSends`: Approve sends the work (PRD R27). */
  approvalSends: boolean;
  /** What keeps a queued work item from starting; empty for every other status (PRD R34). */
  waits: QueueWait[];
  /** The operator can reopen it (PRD R86). */
  reopenable: boolean;
  /** The playbooks Start with guidance… offers an `unstarted` work item, its own among them; empty otherwise (PRD R35). */
  playbookChoices: string[];
  /** Each registered provider's label by ID, for the texts that name a provider. */
  providerLabels: Readonly<Record<string, string>>;
  /** The latest session's provider, else the one its next session starts in. */
  latestProvider: Provider;
  /** The pids that last kept the latest session, an ended Code Mode session, from resuming, which Stop ends (PRD R95); absent otherwise. */
  leftovers?: number[];
}

/** A pool ticket the operator may pick, with its pool triage (PRD R47). */
export interface PoolView {
  ticket: Ticket;
  triage: Triage | null;
  /** The URL a click on its row opens (PRD R79). */
  focus: string | null;
  /** The ticket's links, such as a GitHub issue its thread names (PRD R52, R61). */
  links: Link[];
  /** Started done work items for the ticket with the latest triage's playbook or one it is a return of; above 0 the list marks it Returned (PRD R51). */
  returned: number;
  /** The playbooks Start with guidance… offers, the triage's among them (PRD R35). */
  playbookChoices: string[];
}

/** Everything a window and the list view show, sent whole on each change. */
export interface Snapshot {
  workItems: WorkItemView[];
  /** Oldest first by the source's sort time; the list orders it with the unstarted work items (PRD R27). */
  pool: PoolView[];
  playbooks: { name: string; description: string }[];
  /** Repos an ad-hoc prompt can run in: each source's repo root, the first being the default. */
  repoRoots: string[];
  /** The schedules Run now offers, in settings order (PRD R82). */
  schedules: { name: string; playbook: string }[];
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
  /** How rows shorten other repositories' keys (PRD R27); absent from an older hub's. */
  repoKeys?: RepoKeys;
  /** The pull requests of open work items, by their link's canonical key, as their code hosts last read them (PRD R92); absent from an older hub. */
  pullRequests?: Record<string, PullRequestStatus>;
  /** The terminal holder's sessions joined with the store, orphans first (PRD R94); absent when it holds none. */
  held?: HeldSession[];
  /** The terminal holder's build against the installed one, and its last restart (architecture.md § Restarting the holder); absent with no holder connected and no restart. */
  holder?: HolderState;
}


/** Each source's home repository and label, and each other repository's short name: its label, else its name when no other owner shares it. */
export function repoKeysOf(settings: Settings, stored: Readonly<Record<string, readonly string[]>>): RepoKeys {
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

  return { homes: Object.fromEntries(Object.entries(settings.sources).map(([name, source]) => [name, homeRepo(source)])), prefixes };
}


/** Builds a work item's view as the snapshot shows it, and counts a ticket's returns (PRD R51); the list's search further back builds older Done rows with it. */
export function workItemViews(store: Store, inputs: SnapshotInputs, providers: ProviderDeclarations): { view: (item: WorkItem) => WorkItemView; returned: (items: WorkItem[], playbook: string | null, ticket: Ticket) => number } {
const { settings } = inputs;
const playbooks = new Map(inputs.playbooks);
const guarded = new Map(inputs.guarded);
const providerLabels = Object.fromEntries(inputs.providers.map(({ id, label }) => [id, label]));
const leftoversOf = (latest: Session | undefined): { leftovers?: number[] } => {
  const pids = latest === undefined ? undefined : guarded.get(latest.id);

  return pids === undefined || latest?.codeMode !== true || latest.state !== 'ended' || (latest.lastTree?.length ?? 0) === 0 ? {} : { leftovers: pids };
};
  // Returned counts earlier work items with the same playbook, or one it is a return of, that started a session; a failed launch has no shortId.
  const started = (item: WorkItem) => store.sessions.sessionsFor(item.id).some((session) => session.shortId !== null);
  const returned = (items: WorkItem[], playbook: string | null, ticket: Ticket) => {
    // A schedule's runs repeat by design, so they are not returns (PRD R82).
    if (playbook === null || ticket.source === SCHEDULE_SOURCE) {
      return 0;
    }

    const counted = new Set([playbook, ...(playbooks.get(playbook)?.returnOf ?? [])]);

    return items.filter((item) => item.playbook !== null && counted.has(item.playbook) && started(item)).length;
  };
  const queue = queueRecords(store, settings.sessions.concurrency);

  return {
    returned,
    view: (item) => {
      const ticket = store.work.ticket(item.ticketId)!;
      const triages = store.work.triagesFor(item.id);

      return {
        ...item,
        ticket,
        host: store.work.host(item.ticketId),
        approval: store.work.approval(item.id),
        triage: triages.at(-1) ?? null,
        state: store.conversations.workItemState(item.id),
        focus: effectiveFocus(triages, ticket.url),
        sessions: store.sessions.sessionsFor(item.id).map(({ lastTree: _lastTree, ...session }) => ({ ...session, view: sessionViewOf(providers, session) })),
        ...leftoversOf(store.sessions.sessionsFor(item.id).at(-1)),
        worktree: store.work.worktreeFor(item.ticketId),
        links: store.work.linksFor(item.ticketId),
        pastes: store.work.pastesFor(item.id),
        comments: store.work.commentsFor(item.id),
        returned: returned(store.work.workItemsForTicket(item.ticketId).filter((other) => other.id < item.id), item.playbook, ticket),
        parent: item.parentId === null ? null : store.work.ticket(store.work.workItem(item.parentId)!.ticketId),
        moved: ticket.adhocKey !== null && store.work.workItemsForTicket(item.ticketId)[0]?.id === item.id,
        approvalSends: item.playbook !== null && playbooks.get(item.playbook)?.approvalSends === true,
        waits: item.status === 'queued' ? queueWaits(queue, queuedItem(store, item, itemProvider(settings, playbooks, item)), inputs.now) : [],
        reopenable: reopenRefusal(item, store.work.workItemsForTicket(item.ticketId), ticket) === null,
        playbookChoices: item.status === 'unstarted' ? playbookChoices(item.playbook, ticket.source, playbooks) : [],
        providerLabels,
        latestProvider: store.sessions.sessionsFor(item.id).at(-1)?.provider ?? itemProvider(settings, playbooks, item),
      };
    },
  };
}

/** The snapshot of `store` and `inputs`, with each session as its provider among `providers` shows it. */
export function buildSnapshot(store: Store, inputs: SnapshotInputs, providers: ProviderDeclarations): Snapshot {
  const { settings, settingsError, playbookErrors } = inputs;
  const playbooks = new Map(inputs.playbooks);
  const enabled = new Set(inputs.enabled);
  const sources = new Set(inputs.sources);
  const { view, returned } = workItemViews(store, inputs, providers);
  const held = inputs.held;

  return {
    workItems: store.work.workItems(doneSince(inputs.now)).map(view),
    pool: store.work
      .poolTickets()
      .map((ticket) => ({ ticket, items: store.work.workItemsForTicket(ticket.id) }))
      // A disabled source's pool is not read, so its tickets are not shown.
      .filter(({ ticket, items }) => sources.has(ticket.source) && items.every((item) => item.status === 'done'))
      .map(({ ticket, items }) => {
        const triages = store.work.poolTriages(ticket.id);
        const triage = triages.at(-1) ?? null;

        return { ticket, triage, focus: effectiveFocus(triages, ticket.url), links: store.work.linksFor(ticket.id), returned: returned(items, triage?.playbook ?? null, ticket), playbookChoices: playbookChoices(triage?.playbook ?? null, ticket.source, playbooks) };
      }),
    playbooks: [...playbooks.values()].filter((playbook) => playbook.kind === 'task').map(({ name, description }) => ({ name, description })),
    repoRoots: repoRoots(settings, store.work.reposBySource()),
    schedules: Object.entries(settings.schedules).map(([name, schedule]) => ({ name, playbook: schedule.playbook })),
    sources: [...sources],
    providers: inputs.providers,
    sourceStates: Object.entries(settings.sources)
      .filter(([name]) => name !== ADHOC_SOURCE)
      .map(([name, source]) => ({ name, kind: source.kind, label: inputs.kinds[source.kind]?.label ?? source.kind, ...(inputs.kinds[source.kind]?.icon === undefined ? {} : { icon: inputs.kinds[source.kind]!.icon }), enabled: enabled.has(name) })),
    namespaces: Object.fromEntries(Object.entries(settings.sources).map(([name, source]) => [name, source.namespace])),
    configDir: inputs.configDir,
    errors: {
      settings: settingsError,
      playbooks: playbookErrors.map((entry) => `${entry.name}: ${entry.error}`),
      hooks: [inputs.nodeError, ...inputs.providers.map(({ id }) => inputs.hookErrors[id] ?? null)].filter((error) => error !== null).join(' ') || null,
      sources: { ...inputs.sourceErrors },
    },
    repoKeys: repoKeysOf(settings, store.work.reposBySource()),
    pullRequests: { ...inputs.pullRequests },
    ...(held.length > 0 ? { held } : {}),
    ...(inputs.holder === null ? {} : { holder: inputs.holder }),
  };
}

