import { shownTitle } from '@volant/domain/model';
import { DEFAULT_TILE_COLOR } from '@volant/shared/list/workLook';
import type { IconShapes, TileColor } from '@volant/shared/list/workLook';
import { workIconShapes } from './workIcons.js';
import type { BoardTicket } from '@volant/shared/routes/extensionRoutes';
import type { ProviderDescriptor } from '@volant/shared/routes/newSessionRoutes';
import type { Provider } from '@volant/domain/model';
import type { LinkState, LinkView } from '@volant/domain/contract/linkKind';
import type { PageRowIssue, SourceIcon } from '@volant/shared/routes/listHeaderRoutes';
import { stateStale } from '@volant/domain/conversation/conversation';
import { markOf, turnOf } from '@volant/domain/list/group';
import { STOPPED } from '@volant/domain/transitions/sessionStop';
import { AUTO_START_OFF, NOTHING_NEW } from '@volant/domain/transitions/triage';
import { MARK_GLYPHS, MARK_TITLES } from '@volant/shared/list/marks';
import type { IconTone, Mark } from '@volant/shared/list/marks';
import { wakeText } from '@volant/shared/list/snooze';
import { linkKey, linkView, type LinkKinds } from '@volant/domain/links/linkKinds';
import { heldTexts } from '../sessions/held.js';
import { offersOn } from '../work-item-actions/workActions.js';
import type { ActionRow, WorkActions } from '../work-item-actions/workActions.js';
import { pageActions } from '../work-item-actions/pageActions.js';
import type { PageAction } from '@volant/shared/routes/workItemActionRoutes';
import { pageOpens } from '../work-item-actions/pageOpens.js';
import type { PageOpen } from '../work-item-actions/pageOpens.js';
import type { HeldSession } from '@volant/shared/routes/controlRoutes';
import { boardTicketsOf } from './boardTickets.js';
import { noticesOf } from './notices.js';
import type { InfoNotice, Notice, PageNotice } from './notices.js';
import { windowOf } from '../access/workspaces.js';
import type { RowTarget } from './rowTarget.js';
import { age, CAPS, clip, CONTROL_GLYPHS, doneBand, GROUP_EMPTY, GROUP_TITLES, linkContext, listGroups, externalRef, playbookText, priorityTitle, realPlaybook, rowRepo, queuedTime, rowTime, searchDescription, staleSince, startPromptText, stripeOf, ticketKey, shownKey, waitTexts, limitTexts, blockerTexts } from './rows.js';
import type { KeyLabels, RepoKeys, RowGroup } from './rows.js';
import { SESSION_ENDED_MESSAGE, TURN_ENDED_MESSAGE } from '../transitions/statusStore.js';
import type { PoolView, Snapshot, WorkItemView } from './snapshot.js';

/** A piece of a row's third line: its text, its tooltip, and `warning` or `error` to colour it. */
export interface RowText {
  text: string;
  title: string | null;
  /** `dim`: a state whose turn or session has ended. */
  tone: 'warning' | 'error' | 'dim' | null;
}

/**
 * A row of the held sessions window: the work item's key or `No work item`, the session IDs, folder, state, idle time, memory and
 * attached terminals; an orphan is one no session of the store names.
 */
export interface HeldRow {
  session: string;
  item: string;
  workItemId: number | null;
  nativeSessionId: string;
  cwd: string;
  state: string;
  idle: string;
  memory: string;
  clients: number;
  orphan: boolean;
  /** The process has exited, whatever state the store still holds; Stop is then refused. */
  exited: boolean;
}

/** A link of a row: a pull request, an issue or another link, drawn as a badge on line 2 (`linksOf`). */
export interface RowLink {
  label: string;
  url: string;
  kind: 'pr' | 'issue' | 'url';
  badge: string;
  glyph: string;
  icon?: SourceIcon;
  color: LinkView['color'];
  /** Its state on its host, as last read; absent until read and on other links. */
  state?: LinkState;
  mentioned: boolean;
}

/**
 * A row of the page's list: its three lines, its mark and its stripe; a work item's with its ID, or a pool ticket's,
 * which has no conversation, with its ticket's ID and no work item.
 */
export interface PageRow {
  workItemId: number | null;
  ticketId: number | null;
  /** The work item's name, else its ticket's title. */
  title: string;
  /** The ticket's title while the work item has a name; left out otherwise. */
  sourceTitle?: string;
  /** The work item's icon tile, while it has an icon or a colour chosen: its icon's shapes, null for none, and its colour. */
  tile?: { icon: IconShapes | null; color: TileColor };
  /** When the work item was pinned to the side bar, which orders the pinned ones; left out while not pinned. */
  pinnedAt?: number;
  /** Line 1: the priority dot's tooltip on a priority ticket, or null, and the time in queue, or the done time on a Done row. */
  priority: string | null;
  time: { text: string; title: string } | null;
  /** The ticket's key, such as `gh 18941`, and its source's plugin, which colours its pill; `url` is the ticket's, empty for an ad-hoc one. */
  ticket: string;
  /** The source's plugin, such as `github`, which picks its icon; the source's name when it is no longer configured. */
  sourceKind: string;
  url: string;
  /** Line 2's repository (`rowRepo`): its shown name and its whole name or folder; left out when not known or the primary repository. */
  repo?: { text: string; title: string };
  /** Line 2's reference to the ticket in its source, such as `#18941` (`externalRef`), a link to the ticket; left out where it has none. */
  ref?: string;
  /** The playbook, or what stands in for one (`playbookText`), which search and History show. */
  playbook: string;
  /** `playbook` stands in for a playbook: an ad-hoc work item's origin or a running triage (`realPlaybook`); line 2 leaves it out. */
  standIn?: true;
  /**
   * Line 2 after the playbook: the ticket's links, a link to the ticket itself left out, mentioned ones last; then at its end the comment icon
   * with the comments, oldest first, as its tooltip, and the Returned count.
   */
  links: RowLink[];
  returned: number;
  comment: { glyph: string; title: string } | null;
  /** Line 3: the mark, its codicon glyph and its meaning in words, then waits, wake time, the parent, and the stage or approval summary. */
  mark: { kind: Mark; glyph: string; title: string; icon?: string; tone?: IconTone } | null;
  details: RowText[];
  /** The work item's active error or warning, shown in the open work item above the composer; absent when none. */
  issue?: PageRowIssue;
  /** The left stripe's colour: failed, blocked or asking, the operator's turn, or none on the agent's turn. */
  stripe: 'error' | 'warning' | 'turn' | null;
  /** A Ready for review row on the agent's turn, which the list dims. */
  dim: boolean;
  /** The work item actions the row offers, in menu order. */
  actions: PageAction[];
  /** The label of the row's main action, shown as its button; else null. */
  main: string | null;
  /** What the row opens: Open in VS Code, run with `row-command`, and Open report, opened in a file tab. */
  opens: PageOpen[];
  /** What the list's search matches: the title, key, linked pull requests and issues, playbook, group and branch. */
  search: string;
  /** A Done row's date band, such as `Today`, or an older Done row's month, such as `October 2026`; null in the other groups. */
  band: string | null;
  /** Line 1's waiting questions after the title: how many of the work item's questions wait on the operator; 0 on a pool ticket's row. */
  questions: number;
  /** A session other than the current one whose prompt the questions wait in, which they open; left out for the current session. */
  questionSession?: string;
  /** The ticket whose History the row's menu opens: its ID and key. */
  history: { ticketId: number; key: string } | null;
  /** The provider of the work item's latest session, whose mark ends line 3, muted once the session has ended or failed; absent on a row with no session. */
  provider?: { id: string; live: boolean };
}

/** A group of the page's list, with its codicon glyph. */
export interface PageListGroup {
  key: RowGroup;
  title: string;
  glyph: string;
  /** What the group says when it has no rows, or null. */
  empty: string | null;
  rows: PageRow[];
}

/**
 * One header icon: the sources of one kind. The icon is on while any of them is polled. A kind with one source toggles it on click; a kind with
 * several opens a menu with a check box per source.
 */
export interface SourceGroup {
  kind: string;
  /** The plugin's name for the kind, such as `GitHub`. */
  label: string;
  icon?: SourceIcon;
  enabled: boolean;
  /** The icon's tooltip: each source and whether it is polled, then what a click does. */
  title: string;
  sources: { name: string; enabled: boolean }[];
}

/** What the page's list header shows besides the list: the bell's notices, the source icons and what More Actions offers. */
export interface PageHeader {
  /** The bell's notices not dismissed, oldest first. */
  notices: PageNotice[];
  /** The configured sources but ad-hoc, by kind in order of first appearance, as the header's icons show them. */
  sources: SourceGroup[];
  /** The repositories in settings, in the order New session offers them. */
  repos: Array<{ name: string; folder: string }>;
  /** `primaryRepo`, which rows never name; a search further back asks again when it or `repos` changes. */
  primaryRepo: string;
  /** The schedules the New session form can run now. */
  schedules: { name: string; playbook: string }[];
  /** `sessions.autoStart`, which the header's switch shows and sets. */
  autoStart: boolean;
  /** The registered providers, in display order, whose marks the conversation picker draws. */
  providers: ProviderDescriptor[];
}

/** What the server's pages and the extension read of the list, built whole from one snapshot on each change. */
export interface ReadModel extends Omit<PageHeader, 'notices'> {
  groups: PageListGroup[];
  /**
   * The bell's notices: settings, playbook, hook and source errors, what an unconfigured Volant Code
   * folder lacks, held sessions without a work item, and the terminal holder's.
   */
  notices: Notice[];
  /** One-time notices, which go to the pages as a toast: a holder restart that went well. */
  info: InfoNotice[];
  /** The snapshot's held sessions, orphans first; absent when the holder holds none. */
  held?: HeldRow[];
  /** The extension's board cards. */
  cards: BoardTicket[];
}

/** The read model of `snapshot`: rows by group in list order, links named by `linkKinds`, each row offering those of `actions` that apply to it. */
export function readModel(snapshot: Snapshot, now: number, windows: string, linkKinds: LinkKinds, actions: WorkActions): ReadModel {
  const groups = listGroups(snapshot);
  const keys: RowGroup[] = [
    'review',
    ...(groups.blocked.length === 0 ? [] : (['blocked'] as const)),
    'progress',
    'unstarted',
    ...(groups.snoozed.length === 0 ? [] : (['snoozed'] as const)),
    'done',
  ];
  // Done is sorted newest first, so each band's rows are consecutive.
  const row = (group: RowGroup) => (entry: WorkItemView | PoolView) =>
    pageRow(snapshot, entry, group, now, windows, group === 'done' && 'status' in entry ? doneBand(entry.doneAt ?? entry.createdAt, now) : null, linkKinds, actions);

  return {
    ...noticesOf(snapshot),
    groups: keys.map((key) => ({ key, title: GROUP_TITLES[key], glyph: GROUP_GLYPHS[key], empty: GROUP_EMPTY[key] ?? null, rows: groups[key].map(row(key)) })),
    sources: sourceGroups(snapshot.sourceStates),
    repos: snapshot.repos,
    primaryRepo: snapshot.primaryRepo,
    schedules: snapshot.schedules,
    autoStart: snapshot.autoStart,
    providers: snapshot.providers,
    ...(snapshot.held === undefined ? {} : { held: snapshot.held.map((one) => heldRow(snapshot, one, now)) }),
    cards: boardTicketsOf(snapshot),
  };
}

/**
 * The page's list: the read model's groups, each work item's row with its waiting questions as `questions` counts them (`Questions.waiting`),
 * and the background session they wait in, which the row's questions open.
 */
export function pageList(model: Pick<ReadModel, 'groups'>, snapshot: Pick<Snapshot, 'workItems'>, questions: (item: WorkItemView) => { count: number; session: string | null } = () => ({ count: 0, session: null })): PageListGroup[] {
  const items = new Map(snapshot.workItems.map((item) => [item.id, item]));

  return model.groups.map((group) => ({
    ...group,
    rows: group.rows.map((row) => {
      if (row.workItemId === null) {
        return row;
      }

      const waiting = questions(items.get(row.workItemId)!);

      return { ...row, questions: waiting.count, ...(waiting.session === null ? {} : { questionSession: waiting.session }) };
    }),
  }));
}

/** The page's list header, from the read model, so the header and the list agree; the New session form asks `page-folders` for its folders. */
export function pageHeader(model: Omit<PageHeader, 'notices'>, notices: PageNotice[]): PageHeader {
  return { notices, sources: model.sources, repos: model.repos, primaryRepo: model.primaryRepo, schedules: model.schedules, autoStart: model.autoStart, providers: model.providers };
}

/** The row listed for `target`, or null when no group lists it. */
export function listedRow(model: Pick<ReadModel, 'groups'>, target: RowTarget): PageRow | null {
  return model.groups.flatMap((group) => group.rows).find((row) => ('workItemId' in target ? row.workItemId === target.workItemId : row.workItemId === null && row.ticketId === target.ticketId)) ?? null;
}

/** The row listed for `target` as its actions see it, from the snapshot the read model was built from; null when no group lists it. */
export function actionRowOf(model: Pick<ReadModel, 'groups'>, snapshot: Pick<Snapshot, 'workItems' | 'pool' | 'repoKeys'>, target: RowTarget): ActionRow | null {
  const group = model.groups.find((one) => listedRow({ groups: [one] }, target) !== null);
  const ticket = group === undefined ? null : listedRow({ groups: [group] }, target)!.ticket;
  const item = 'workItemId' in target ? snapshot.workItems.find((one) => one.id === target.workItemId) : undefined;
  const pool = 'ticketId' in target ? snapshot.pool.find((one) => one.ticket.id === target.ticketId) : undefined;

  if (group === undefined || ticket === null) {
    return null;
  }

  return item !== undefined ? { item, ticket, labels: snapshot.repoKeys.labels } : pool === undefined ? null : { pool, ticket };
}

/** What the search box matches in a row: the work item's name, the ticket's title, key, linked pull requests and issues, playbook, group and branch. */
export function searchText(entry: Pick<WorkItemView, 'name' | 'ticket' | 'links' | 'status' | 'playbook' | 'taskPrompt' | 'moved' | 'worktree'> | PoolView, group: RowGroup, snapshot: Pick<Snapshot, 'namespaces' | 'repoKeys'>, linkKinds: LinkKinds): string {
  return ['status' in entry ? (entry.name ?? '') : '', entry.ticket.title, searchDescription(entry as WorkItemView | PoolView, group, snapshot.namespaces, linkKinds, snapshot.repoKeys), 'status' in entry ? (entry.worktree?.branch ?? '') : ''].filter((part) => part !== '').join(' · ');
}

/** A work item row's tile and pin (`PageRow`), each left out when the work item has none. */
function lookOf(item: Pick<WorkItemView, 'icon' | 'color' | 'pinnedAt'>): Pick<PageRow, 'tile' | 'pinnedAt'> {
  const icon = item.icon == null ? null : workIconShapes(item.icon);

  return {
    ...(icon === null && item.color == null ? {} : { tile: { icon, color: item.color ?? DEFAULT_TILE_COLOR } }),
    ...(item.pinnedAt == null ? {} : { pinnedAt: item.pinnedAt }),
  };
}

/** A row of `group` with the `actions` it offers. */
export function pageRow(snapshot: Snapshot, entry: WorkItemView | PoolView, group: RowGroup, now: number, windows: string, band: string | null, linkKinds: LinkKinds, actions: WorkActions): PageRow {
  const kind = snapshot.sourceStates.find((source) => source.name === entry.ticket.source)?.kind;
  const ticket = shownKey(entry.ticket, snapshot.repoKeys);
  const offered = pageActions(offersOn(actions, 'status' in entry ? { item: entry, ticket, labels: snapshot.repoKeys.labels } : { pool: entry, ticket }));
  const lines = 'status' in entry ? itemLines(entry, now, group === 'review', snapshot.repoKeys) : poolLines(entry, now);
  const report = 'status' in entry && entry.status === 'awaiting-approval' ? (entry.approval?.draft ?? null) : null;
  const playbook = playbookText(entry, snapshot.namespaces);
  const repo = rowRepo(entry, snapshot);
  const ref = externalRef(entry.ticket);
  const latest = 'status' in entry ? entry.sessions.at(-1) : undefined;

  return {
    workItemId: 'status' in entry ? entry.id : null,
    ticketId: 'status' in entry ? null : entry.ticket.id,
    title: 'status' in entry ? shownTitle(entry, entry.ticket) : entry.ticket.title,
    ...('status' in entry && entry.name != null ? { sourceTitle: entry.ticket.title } : {}),
    ...('status' in entry ? lookOf(entry) : {}),
    priority: priorityTitle(entry.triage),
    time: lines.time,
    ticket,
    sourceKind: kind ?? entry.ticket.source,
    url: entry.ticket.url,
    ...(repo === null ? {} : { repo }),
    ...(ref === null ? {} : { ref }),
    playbook,
    ...(playbook !== '' && realPlaybook(entry) === null ? { standIn: true as const } : {}),
    links: linksOf(entry, linkKinds, snapshot.repoKeys, snapshot.linkStates ?? {}),
    returned: entry.returned,
    comment: 'status' in entry ? commentOf(entry) : null,
    mark: lines.mark,
    details: lines.details,
    ...(lines.issue === undefined ? {} : { issue: lines.issue }),
    stripe: 'status' in entry ? stripeOf(entry) : null,
    dim: lines.dim,
    actions: offered,
    main: offered.find((one) => one.group === 'main')?.label ?? null,
    opens: pageOpens('status' in entry ? windowOf(entry, windows, snapshot.repoKeys.labels) : null, report),
    search: searchText(entry, group, snapshot, linkKinds),
    band,
    questions: 0,
    history: { ticketId: entry.ticket.id, key: ticketKey(entry.ticket, snapshot.repoKeys.labels) },
    ...(latest === undefined ? {} : { provider: { id: latest.provider, live: latest.state !== 'ended' && latest.state !== 'failed' } }),
  };
}

function heldRow(snapshot: Snapshot, one: HeldSession, now: number): HeldRow {
  const { item, nativeSessionId, idle, memory } = heldTexts(one, now);
  const owner = one.workItemId === null ? undefined : snapshot.workItems.find((entry) => entry.id === one.workItemId);

  // The page names the work item by its key and title; `server.js holder list` keeps the key alone.
  return { session: one.session, item: owner === undefined ? item : `${item} · ${shownTitle(owner, owner.ticket)}`, workItemId: one.workItemId, nativeSessionId, cwd: one.cwd, state: one.state, idle, memory, clients: one.clients, orphan: one.orphan, exited: one.exitedAt !== null };
}

export function sourceGroups(states: Snapshot['sourceStates']): SourceGroup[] {
  const kinds = [...new Set(states.map((state) => state.kind))];

  return kinds.map((kind) => {
    const sources = states.filter((state) => state.kind === kind).map(({ name, enabled }) => ({ name, enabled }));
    const lines = sources.map((source) => `${source.name}: ${source.enabled ? 'on' : 'off'}`);
    const only = sources.length === 1 ? sources[0]! : null;
    const action = only === null ? 'Click to choose which are on.' : only.enabled ? 'Click to turn it off.' : 'Click to turn it on.';

    const first = states.find((state) => state.kind === kind)!;

    return { kind, label: first.label, ...(first.icon === undefined ? {} : { icon: first.icon }), enabled: sources.some((source) => source.enabled), title: [...lines, action].join('\n'), sources };
  });
}

type RowLines = Pick<PageRow, 'time' | 'mark' | 'details' | 'issue' | 'dim'>;

/** The codicon glyph for `warning`, shown on blocked work items that need the operator's attention. */
const WARNING_GLYPH = '\u{ea6c}';

/** Routine stop reasons that pause a work item calmly rather than alerting with a warning icon. */
const ROUTINE_STOPS: ReadonlySet<string> = new Set([TURN_ENDED_MESSAGE, SESSION_ENDED_MESSAGE, STOPPED, NOTHING_NEW, AUTO_START_OFF]);

/** The work item's active error or warning and its severity tier, or null when it has neither. */
function itemIssue(item: WorkItemView): PageRowIssue | null {
  // Done preserves an earlier error in the store, so only an intentional done warning remains active.
  const notes = (item.status === 'done' ? [item.warning] : [item.error, item.warning]).filter((note): note is string => note !== null);

  if (notes.length === 0) {
    return null;
  }

  const tone: IconTone = item.status === 'failed' ? 'error' : item.warning === null && item.error !== null && ROUTINE_STOPS.has(item.error) ? 'muted' : 'attention';

  return { tone, text: notes.join('\n') };
}

/** Line 3's mark with its severity icon, tone and full tooltip when the work item has an error or warning. */
function itemMark(kind: Mark | null, issue: PageRowIssue | null): PageRow['mark'] {
  if (kind === null) {
    return null;
  }

  if (kind === 'failed' || issue?.tone === 'error') {
    return {
      kind,
      glyph: MARK_GLYPHS.failed,
      ...(kind === 'failed' ? {} : { icon: 'error', tone: 'error' as const }),
      title: issue?.text ?? MARK_TITLES.failed,
    };
  }

  if (kind === 'blocked') {
    if (issue?.tone === 'muted') {
      return { kind, glyph: MARK_GLYPHS.blocked, title: issue.text, tone: 'muted' };
    }

    return { kind, glyph: WARNING_GLYPH, icon: 'warning', title: issue?.text ?? MARK_TITLES.blocked, tone: 'attention' };
  }

  if (issue?.tone === 'attention') {
    return { kind, glyph: WARNING_GLYPH, icon: 'warning', title: `${MARK_TITLES[kind]}\n${issue.text}`, tone: 'attention' };
  }

  return { kind, glyph: MARK_GLYPHS[kind], title: issue === null ? MARK_TITLES[kind] : `${MARK_TITLES[kind]}\n${issue.text}` };
}

/** A work item's line 1 time and line 3; a row in Ready for review, `review`, is dimmed on the agent's turn. */
function itemLines(item: WorkItemView, now: number, review: boolean, keys: RepoKeys): RowLines {
  const kind = markOf(item);
  const turn = item.ticket.snoozed ? null : turnOf(item);
  const issue = itemIssue(item);
  const details: RowText[] =
    item.status === 'failed'
      ? orMarkTitle(kind, issue === null ? [] : [clipped(issue.text, CAPS.note, null)])
      : kind === null
        ? [
            ...blockerTexts(item.ticket, item.status).map(({ text, title }) => ({ text, title, tone: 'warning' as const })),
            ...wake(item.ticket),
            ...(issue === null ? [] : [clipped(issue.text, CAPS.note, null)]),
          ]
        : orMarkTitle(kind, [
            ...[...startPromptText(item), ...limitTexts(item, now), ...waitTexts(item)].map(({ text, title }) => ({ text, title, tone: null })),
            ...blockerTexts(item.ticket, item.status).map(({ text, title }) => ({ text, title, tone: 'warning' as const })),
            ...wake(item.ticket),
            ...(kind === 'question' || kind === 'permission' ? [] : progress(item, now)),
          ]);

  return {
    time: rowTime(item, now),
    mark: itemMark(kind, issue),
    details,
    ...(issue === null ? {} : { issue }),
    dim: review && turn === 'agent',
  };
}

/** Line 3 with nothing but the mark names the mark in words, so the icon is never alone. */
function orMarkTitle(kind: Mark | null, details: RowText[]): RowText[] {
  return kind !== null && details.length === 0 ? [{ text: MARK_TITLES[kind], title: null, tone: null }] : details;
}

function poolLines(entry: PoolView, now: number): RowLines {
  const { ticket, triage } = entry;
  const triaging = triage !== null && triage.endedAt === null;
  const error = !triaging && triage?.error != null ? triage.error : null;
  const mark: PageRow['mark'] = triaging
    ? { kind: 'triaging', glyph: MARK_GLYPHS.triaging, title: MARK_TITLES.triaging }
    : error === null
      ? null
      : { kind: 'failed', glyph: MARK_GLYPHS.failed, title: error };

  return {
    time: queuedTime(ticket.arrivedAt === null ? null : { since: ticket.arrivedAt, label: 'In the pool since' }, null, now),
    mark,
    details: orMarkTitle(mark?.kind ?? null, [
      ...blockerTexts(ticket, null).map(({ text, title }) => ({ text, title, tone: 'warning' as const })),
      ...wake(ticket),
      ...(error === null ? [] : [clipped(error, CAPS.note, null)]),
    ]),
    dim: false,
  };
}

/**
 * The ticket's links in the order reported, mentioned ones last, each once by its link kind's canonical key, named by its pull request or issue
 * number when it has one.
 */
function linksOf(entry: WorkItemView | PoolView, kinds: LinkKinds, keys: RepoKeys, states: Readonly<Record<string, LinkState>>): RowLink[] {
  const seen = new Set<string>([linkKey(kinds, entry.ticket.url)]);
  const ordered = [...entry.links.filter((link) => !link.mentioned), ...entry.links.filter((link) => link.mentioned)];

  return ordered.flatMap((link): RowLink[] => {
    const key = linkKey(kinds, link.target);

    if (seen.has(key)) {
      return [];
    }

    seen.add(key);

    const state = states[key];
    const view = linkView(kinds, link.target, { ...linkContext(entry.ticket, keys, link.label), ...(state === undefined ? {} : { state }) });

    return [{ label: view.rowLabel, url: link.target, kind: view.kind, badge: view.badge, glyph: view.glyph, ...(view.icon === undefined ? {} : { icon: view.icon }), color: view.color, ...(state === undefined ? {} : { state }), mentioned: link.mentioned }];
  });
}

function clipped(text: string, max: number, tone: RowText['tone'] = null): RowText {
  const { text: shown, full } = clip(text, max);

  return { text: shown, title: full, tone };
}

/** A snoozed row's wake time, unless the snooze is indefinite. */
function wake(ticket: { snoozed: boolean; snoozedUntil: number | null }): RowText[] {
  return ticket.snoozed && ticket.snoozedUntil !== null ? [{ text: `Snoozed until ${wakeText(ticket.snoozedUntil)}`, title: null, tone: null }] : [];
}

/** Line 2's comment icon: each comment under its time, oldest first. */
function commentOf(item: WorkItemView): PageRow['comment'] {
  return item.comments.length === 0 ? null : { glyph: CONTROL_GLYPHS.comment, title: item.comments.map((comment) => `${wakeText(comment.at)}\n${comment.text}`).join('\n\n') };
}

/**
 * The approval summary, else the state's headline, each with its age, for line 3. A state from a session before the work item's latest
 * is dimmed, and its tooltip names it the last state.
 */
function progress(item: WorkItemView, now: number): RowText[] {
  const summary = item.status === 'awaiting-approval' ? (item.approval?.summary ?? null) : null;
  const state = item.state;

  if (summary !== null) {
    const whole = summary.charAt(0).toUpperCase() + summary.slice(1);
    const { text, full } = clip(whole, CAPS.approval);

    return [{ text: `${text} · ${age(item.statusAt, now)}`, title: state === null ? full : `${whole}\nLast state: ${state.headline}`, tone: null }];
  }

  const stale = staleSince(item, now);
  const staleTitle = stale === null ? null : `No state for ${age(stale, now)}`;

  if (state === null) {
    return stale === null ? [] : [{ text: `No state · ${age(stale, now)}`, title: staleTitle, tone: 'warning' }];
  }

  const old = stateStale(state, item.sessions.at(-1)?.id ?? null);
  const { text, full } = clip(state.headline, CAPS.state);
  const title = staleTitle ?? (old === 'session' ? `Last state: ${state.headline}` : full);

  return [{ text: `${text} · ${age(state.at, now)}`, title, tone: stale !== null ? 'warning' : old === null ? null : 'dim' }];
}

/** Each group's glyph: bell, eye, play-circle, inbox, pass and clockface. */
const GROUP_GLYPHS: Record<RowGroup, string> = { blocked: '\u{eaa2}', review: '\u{ea70}', progress: '\u{eba6}', unstarted: '\u{eb09}', done: '\u{eba4}', snoozed: '\u{ec75}' };
