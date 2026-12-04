import type { ProviderDescriptor, SourceIcon } from '@switchboard/core';
import { stateStale } from '@switchboard/core';
import type { Provider, PullRequestStatus } from '@switchboard/core';
import { activeSession, MARK_GLYPHS, MARK_TITLES, markOf, turnOf } from '@switchboard/core/group';
import type { Mark } from '@switchboard/core/group';
import { snoozeChoices, wakeText } from '@switchboard/core/snooze';
import type { SnoozeChoice } from '@switchboard/core/snooze';
import type { RowActionId } from '@switchboard/core/rowRoutes';
import { linkKey, linkView, type LinkKinds, type LinkView } from '@switchboard/core/linkKinds';
import { heldTexts } from '../sessions/held.js';
import type { HeldSession } from '../sessions/held.js';
import { noticesOf } from './notices.js';
import { windowOf } from '../access/workspaces.js';
import type { CodeWindow } from '../access/workspaces.js';
import type { InfoNotice, Notice } from './notices.js';
import {
  age,
  CAPS,
  clip,
  controlsOf,
  isStoppableSession,
  CONTROL_GLYPHS,
  doneBand,
  GROUP_EMPTY,
  GROUP_TITLES,
  linkContext,
  mainControl,
  mainTitle,
  moveControls,
  listGroups,
  playbookText,
  poolControls,
  priorityTitle,
  queuedTime,
  rowKeyOf,
  rowTime,
  searchDescription,
  staleSince,
  startPromptText,
  stripeOf,
  terminalCommand,
  ticketKey,
  shownKey,
  shownNumber,
  waitTexts,
  limitTexts,
  blockerTexts,
} from './rows.js';
import type { Control, RepoKeys, RowGroup, RowOperatorEvent } from './rows.js';
import type { PoolView, Snapshot, WorkItemView } from '../runtime.js';

/** A piece of a row's third line: its text, its tooltip, and `warning` or `error` to colour it. */
export interface RowText {
  text: string;
  title: string | null;
  /** `dim`: a state whose turn or session has ended (architecture.md § States). */
  tone: 'warning' | 'error' | 'dim' | null;
}

/**
 * A session's terminal window (PRD R28, R71): `args` for the agent's CLI, which the server names in `executable` when it sends the view; `name` is
 * the window's `sb:` name, one per session; `handoff` is the Open in Codex stop that runs first (PRD R70); `active` marks a session resumed
 * elsewhere, whose terminal is only brought forward, else its item window opens it.
 */
export interface SessionTerminal {
  provider: Provider;
  sessionId: string;
  cwd: string;
  args: string[];
  name: string;
  title: string;
  handoff: { workItemId: number; sessionId: string } | null;
  active: boolean;
  /** A Code Mode session's attach terminal (PRD R95); the server runs `server.js` with `sessions.nodePath`. */
  codeMode?: true;
  execution?: 'app-server';
  executable?: string;
}

/**
 * A row of the held sessions window (PRD R94): the work item's key or `No work item`, the session IDs, folder, state, idle time, memory and
 * attached terminals; `terminal` opens its attach terminal in the terminal app, null for an orphan, which no session of the store names.
 */
export interface HeldRow {
  session: string;
  item: string;
  nativeSessionId: string;
  cwd: string;
  state: string;
  idle: string;
  memory: string;
  clients: number;
  orphan: boolean;
  /** The process has exited, whatever state the store still holds; Stop is then refused. */
  exited: boolean;
  terminal: SessionTerminal | null;
}

/**
 * What a click does besides the switch: Open in Claude or Codex first, a session to open in the window's view of its provider, or the ticket in
 * the browser for a row with no window.
 */
export type RowOpen =
  | { type: 'question'; workItemId: number; sessionId: string; cwd: string; provider: Provider }
  | { type: 'session'; sessionId: string; cwd: string; provider: Provider }
  | { type: 'url'; url: string };

export interface ListRow {
  /** `item:<work item ID>` or `ticket:<pool ticket ID>`. */
  key: string;
  title: string;
  /** The priority dot's tooltip on a priority ticket, else null (PRD R50). */
  priority: string | null;
  /** The time in queue, or the done time on a Done row, with what it counts. */
  time: { text: string; title: string } | null;
  playbook: string;
  /** The source and key, such as `gh 18941`. */
  ticket: string;
  source: string;
  /** The source's plugin, such as `github`, which picks its icon; the source's name when it is no longer configured. */
  sourceKind: string;
  /**
   * The key without its source's label, such as `18941` for `gh 18941`, which the page shows after the source's logo; null where the key starts
   * otherwise, as another repository's prefix or an ad hoc ticket's folder does.
   */
  ticketNumber: string | null;
  url: string;
  /** The mark, its codicon glyph and its meaning in words. */
  mark: { kind: Mark; glyph: string; title: string } | null;
  /** Line 3 after the mark: waits, wake time, warning and error, the parent, and the stage or approval summary. */
  details: RowText[];
  /** The left stripe's colour (PRD R27): failed, blocked or asking, the operator's turn, or none on the agent's turn. */
  stripe: 'error' | 'warning' | 'turn' | null;
  /** Whose turn it is on an unsnoozed active row; null outside active groups. F8 visits `operator` rows (PRD R73). */
  turn: 'operator' | 'agent' | null;
  /** A Ready for review row on the agent's turn, which the list dims (PRD R27). */
  dim: boolean;
  /** Ready for review rows can be dragged to a new place (PRD R73). */
  movable: boolean;
  window: CodeWindow | null;
  open: RowOpen | null;
  /** The terminal app window Open in terminal opens (PRD R28); null when the row offers none. */
  terminal: SessionTerminal | null;
  /**
   * The server controls in the right-click menu, each with its codicon glyph and the action it runs; Snooze carries no wake time.
   * A control with `confirm` posts only after the operator confirms, such as Delete (PRD R120); one with `input` posts the text the operator
   * enters as the action's `field`, such as Start with guidance… (PRD R77), and with `choice`, a changed choice as the action's `choice.field`,
   * such as Start with guidance…'s playbook (PRD R35).
   */
  controls: {
    id: RowActionId;
    label: string;
    glyph: string;
    action: RowOperatorEvent;
    confirm?: { question: string; detail: string; action: string };
    input?: NonNullable<Control['input']>;
  }[];
  /** The label of the control the row shows as a button, or null (PRD R27). */
  main: string | null;
  /** The main control's codicon glyph, shown before its label, or null. */
  mainGlyph: string | null;
  /** The main control's tooltip, which for Approve names the prompt it runs (PRD R27). */
  mainTitle: string | null;
  /** The drafted texts Copy offers on an `awaiting-approval` row (PRD R60); empty otherwise. */
  pastes: { label: string; file: string }[];
  /** The row's controls that open something rather than run a server action, each with its message: Open changes, History, Open report. */
  commands: { label: string; glyph: string; command: Record<string, unknown> }[];
  /** What the search box matches: the title, key, linked pull requests and issues, playbook, group and branch (PRD R63, R71). */
  search: string;
  /**
   * The ticket's links (PRD R52), a link to the ticket itself left out: `label` names it in the right-click menu (`PR #19002`, `gh 18941` or its
   * label); `badge`, `glyph` and `color` draw it as a badge on line 2, a pull request as its number after the pull request icon, an issue after GitHub's mark as its number, which `label`
   * names with a GitHub source's label (`gh 18941`), or as its key where a repository's prefix starts it. A `mentioned` link,
   * found in the ticket's text (PRD R61), follows the others and is drawn muted. A pull request its source has read carries `pr`, its state,
   * review decision and checks (PRD R92).
   */
  links: { label: string; url: string; kind: 'pr' | 'issue' | 'url'; badge: string; glyph: string; color: LinkView['color']; mentioned: boolean; pr?: PullRequestStatus }[];
  /** How many earlier work items with the same playbook, or one it is a return of, were done, for the return icon and count on line 2 (PRD R51); 0 when it is not marked. */
  returned: number;
  /** The comment icon on line 2, with the work item's comments, oldest first, as its tooltip (PRD R87); null without comments. */
  comment: { glyph: string; title: string } | null;
  /** A Done row's date band, such as `Today` or `Last week` (PRD R27); null in the other groups. */
  band: string | null;
}

export interface ListGroup {
  key: RowGroup;
  title: string;
  /** The group's codicon glyph. */
  glyph: string;
  /** What the group says when it has no rows, or null. */
  empty: string | null;
  rows: ListRow[];
}

/** Everything the list view holds, built whole on each change (PRD R71). */
export interface ListView {
  /**
   * The bell's notices (architecture.md § Web page, List header): settings, playbook, hook and source
   * errors, what an unconfigured Switchboard folder lacks, held sessions without a work item, and the terminal holder's.
   */
  notices: Notice[];
  /** One-time notices, which go to the pages as a toast: a holder restart that went well. */
  info: InfoNotice[];
  groups: ListGroup[];
  /** Snooze's choices with their wake times, (PRD R49); the chosen one's `until` goes with the action. */
  snooze: SnoozeChoice[];
  /** The configured sources but ad-hoc, by kind in order of first appearance, for the header's icons (PRD R3, R71). */
  sources: SourceGroup[];
  /** The repos an ad-hoc prompt can run in, the first being the default (PRD R6). */
  repoRoots: string[];
  /** The schedules the New session form can run now (PRD R82). */
  schedules: { name: string; playbook: string }[];
  /** The registered providers, in display order (PRD R22). */
  providers: ProviderDescriptor[];
  /** The snapshot's held sessions, orphans first (PRD R94); absent when the holder holds none. */
  held?: HeldRow[];
}

/** The rows by group and in list order, as texts the list draws without rules of its own (PRD R27, R71); links are named by `linkKinds`. */
export function listView(snapshot: Snapshot, now: number, windows: string, linkKinds: LinkKinds): ListView {
  const groups = listGroups(snapshot);
  const keys: RowGroup[] = [
    'review',
    ...(groups.blocked.length === 0 ? [] : (['blocked'] as const)),
    'progress',
    'unstarted',
    ...(groups.snoozed.length === 0 ? [] : (['snoozed'] as const)),
    'done',
  ];
  const order = groups.review.map((entry) => (entry as WorkItemView).id);
  // Done is sorted newest first, so each band's rows are consecutive.
  const row = (group: RowGroup) => (entry: WorkItemView | PoolView) =>
    listRow(snapshot, entry, group, now, windows, group === 'review' ? order : null, group === 'done' && 'status' in entry ? doneBand(entry.doneAt ?? entry.createdAt, now) : null, linkKinds);

  return {
    ...noticesOf(snapshot),
    groups: keys.map((key) => ({ key, title: GROUP_TITLES[key], glyph: GROUP_GLYPHS[key], empty: GROUP_EMPTY[key] ?? null, rows: groups[key].map(row(key)) })),
    snooze: snoozeChoices(new Date(now)),
    sources: sourceGroups(snapshot.sourceStates),
    repoRoots: snapshot.repoRoots,
    schedules: snapshot.schedules,
    providers: snapshot.providers,
    ...(snapshot.held === undefined ? {} : { held: snapshot.held.map((one) => heldRow(snapshot, one, now, windows)) }),
  };
}

/** What the search box matches in a row: the title, key, linked pull requests and issues, playbook, group and branch (PRD R63). */
export function searchText(entry: Pick<WorkItemView, 'ticket' | 'links' | 'status' | 'playbook' | 'parentId' | 'taskPrompt' | 'moved' | 'worktree'> | PoolView, group: RowGroup, snapshot: Pick<Snapshot, 'namespaces' | 'repoKeys'>, linkKinds: LinkKinds): string {
  return [entry.ticket.title, searchDescription(entry as WorkItemView | PoolView, group, snapshot.namespaces, linkKinds, snapshot.repoKeys), 'status' in entry ? (entry.worktree?.branch ?? '') : ''].filter((part) => part !== '').join(' · ');
}

/** A row of `group` as the list draws it; `order` is Ready for review's IDs in list order when the row is in that group. */
export function listRow(snapshot: Snapshot, entry: WorkItemView | PoolView, group: RowGroup, now: number, windows: string, order: number[] | null, band: string | null, linkKinds: LinkKinds): ListRow {
  const kind = snapshot.sourceStates.find((source) => source.name === entry.ticket.source)?.kind;
  const shown = 'status' in entry ? itemRow(entry, now, snapshot.namespaces, windows, order, snapshot.repoKeys) : poolRow(entry, now, snapshot.namespaces);

  return { ...shown, ticket: shownKey(entry.ticket, snapshot.repoKeys), ticketNumber: shownNumber(entry.ticket, snapshot.repoKeys), sourceKind: kind ?? entry.ticket.source, search: searchText(entry, group, snapshot, linkKinds), links: linksOf(entry, linkKinds, snapshot.repoKeys, snapshot.pullRequests), returned: entry.returned, comment: 'status' in entry ? commentOf(entry) : null, band };
}

function heldRow(snapshot: Snapshot, one: HeldSession, now: number, windows: string): HeldRow {
  const { item, nativeSessionId, idle, memory } = heldTexts(one, now);
  const owner = one.workItemId === null ? undefined : snapshot.workItems.find((entry) => entry.id === one.workItemId);
  const session = owner?.sessions.find((entry) => entry.id === one.session);
  // Only a session the server attaches to has an attach command: `server.js attach` takes no session in its own terminal.
  const terminal = owner === undefined || session === undefined || one.orphan || session.view.terminal !== 'attach' ? null : attachSessionTerminal(owner, session, windows);

  // The page names the work item by its key and title; `server.js holder list` keeps the key alone.
  return { session: one.session, item: owner === undefined ? item : `${item} · ${owner.ticket.title}`, nativeSessionId, cwd: one.cwd, state: one.state, idle, memory, clients: one.clients, orphan: one.orphan, exited: one.exitedAt !== null, terminal };
}

/**
 * One header icon: the sources of one kind. The icon is on while any of them is polled. A kind with one source toggles it on click; a kind with
 * several opens a menu with a check box per source (PRD R71).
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

/** A work item's row; `order` is Ready for review's IDs in list order when the row is in that group, for its Move controls. */
function itemRow(item: WorkItemView, now: number, namespaces: Record<string, string>, windows: string, order: number[] | null, keys: RepoKeys | undefined): Omit<ListRow, 'sourceKind' | 'ticketNumber' | 'search' | 'links' | 'returned' | 'comment' | 'band'> {
  const kind = markOf(item);
  const controls = order === null ? controlsOf(item) : [...controlsOf(item), ...moveControls(item, order)];
  const turn = item.ticket.snoozed ? null : turnOf(item);
  const report = item.status === 'awaiting-approval' ? (item.approval?.draft ?? null) : null;
  const main = mainControl(item);

  return {
    key: rowKeyOf(item),
    title: item.ticket.title,
    priority: priorityTitle(item.triage),
    time: rowTime(item, now),
    playbook: playbookText(item, namespaces),
    ticket: shownKey(item.ticket, keys),
    source: item.ticket.source,
    url: item.ticket.url,
    mark: kind === null ? null : { kind, glyph: MARK_GLYPHS[kind], title: MARK_TITLES[kind] },
    details: orMarkTitle(kind, [
      ...[...startPromptText(item), ...limitTexts(item, now), ...waitTexts(item)].map(({ text, title }) => ({ text, title, tone: null })),
      ...blockerTexts(item.ticket, item.status).map(({ text, title }) => ({ text, title, tone: 'warning' as const })),
      ...wake(item.ticket),
      ...[item.warning, item.error].filter((note): note is string => note !== null).map((note) => clipped(note, CAPS.note, 'warning')),
      ...(item.parent === null ? [] : [{ text: `From ${shownKey(item.parent, keys)}`, title: item.parent.title, tone: null }]),
      ...(kind === 'question' || kind === 'permission' ? [] : progress(item, now)),
    ]),
    stripe: stripeOf(item),
    turn,
    dim: order !== null && turn === 'agent',
    movable: order !== null,
    window: windowOf(item, windows),
    open: openOf(item, windows),
    terminal: menuTerminal(item, windows),
    controls: serverControls(controls),
    main: main?.label ?? null,
    mainGlyph: main === null ? null : CONTROL_GLYPHS[main.icon],
    mainTitle: main === null ? null : mainTitle(item, main),
    pastes: item.status === 'awaiting-approval' ? item.pastes.map(({ label, file }) => ({ label, file })) : [],
    // Open in terminal runs in the terminal app, so it is not among these.
    commands: [...windowCommands(controls.filter((control) => control.message['type'] !== 'terminal')), ...(report === null ? [] : [{ label: 'Open report', glyph: CONTROL_GLYPHS['symbol-file'], command: { type: 'openUrl', url: report } }])],
  };
}

/** Line 3 with nothing but the mark names the mark in words, so the icon is never alone (PRD R27). */
function orMarkTitle(kind: Mark | null, details: RowText[]): RowText[] {
  return kind !== null && details.length === 0 ? [{ text: MARK_TITLES[kind], title: null, tone: null }] : details;
}

function poolRow(entry: PoolView, now: number, namespaces: Record<string, string>): Omit<ListRow, 'sourceKind' | 'ticketNumber' | 'search' | 'links' | 'returned' | 'comment' | 'band'> {
  const { ticket, triage } = entry;
  const { main, controls } = poolControls(entry);
  const triaging = triage !== null && triage.endedAt === null;

  return {
    key: rowKeyOf(entry),
    title: ticket.title,
    priority: priorityTitle(triage),
    time: queuedTime(ticket.arrivedAt === null ? null : { since: ticket.arrivedAt, label: 'In the pool since' }, null, now),
    playbook: playbookText(entry, namespaces),
    ticket: shownKey(ticket, undefined),
    source: ticket.source,
    url: ticket.url,
    mark: triaging ? { kind: 'triaging', glyph: MARK_GLYPHS.triaging, title: MARK_TITLES.triaging } : null,
    details: orMarkTitle(triaging ? 'triaging' : null, [
      ...blockerTexts(ticket, null).map(({ text, title }) => ({ text, title, tone: 'warning' as const })),
      ...wake(ticket),
      ...(triage?.error == null ? [] : [clipped(triage.error, CAPS.note, 'warning')]),
    ]),
    stripe: null,
    turn: null,
    dim: false,
    movable: false,
    window: null,
    open: entry.focus === null ? null : { type: 'url', url: entry.focus },
    terminal: null,
    controls: serverControls(controls),
    main: main?.label ?? null,
    mainGlyph: main === null ? null : CONTROL_GLYPHS[main.icon],
    mainTitle: main?.label ?? null,
    pastes: [],
    commands: windowCommands(controls),
  };
}

/**
 * The ticket's links in the order reported, mentioned ones last, each once by its link kind's canonical key, named by its pull request or issue
 * number when it has one (PRD R52, R61).
 */
function linksOf(entry: WorkItemView | PoolView, kinds: LinkKinds, keys: RepoKeys | undefined, pullRequests: Snapshot['pullRequests'] = {}): ListRow['links'] {
  const seen = new Set<string>([linkKey(kinds, entry.ticket.url)]);
  const ordered = [...entry.links.filter((link) => !link.mentioned), ...entry.links.filter((link) => link.mentioned)];

  return ordered.flatMap((link): ListRow['links'] => {
    const { mentioned } = link;
    const key = linkKey(kinds, link.target);

    if (seen.has(key)) {
      return [];
    }

    seen.add(key);

    const view = linkView(kinds, link.target, linkContext(entry.ticket, keys, link.label));
    const pr = view.kind === 'pr' ? pullRequests[key] : undefined;

    return [{ label: view.rowLabel, url: link.target, kind: view.kind, badge: view.badge, glyph: view.glyph, color: view.color, mentioned, ...(pr === undefined ? {} : { pr }) }];
  });
}

function clipped(text: string, max: number, tone: RowText['tone'] = null): RowText {
  const { text: shown, full } = clip(text, max);

  return { text: shown, title: full, tone };
}

/**
 * A snoozed row's wake time, unless the snooze is indefinite, then the snooze's comment (PRD R49). With a comment the wake time is only its
 * date, with the whole time as its tooltip, so the comment keeps most of line 3.
 */
function wake(ticket: { snoozed: boolean; snoozedUntil: number | null; snoozeComment?: string | null }): RowText[] {
  if (!ticket.snoozed) {
    return [];
  }

  const comment = ticket.snoozeComment ?? null;
  const until = ticket.snoozedUntil;
  const day = (time: number) => new Date(time).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });

  return [
    ...(until === null ? [] : [comment === null ? { text: `Snoozed until ${wakeText(until)}`, title: null, tone: null } : { text: `Snoozed until ${day(until)}`, title: `Snoozed until ${wakeText(until)}`, tone: null }]),
    ...(comment === null ? [] : [{ ...clipped(oneLine(comment), CAPS.note), title: comment }]),
  ];
}

/** Line 2's comment icon: each comment under its time, oldest first (PRD R87). */
function commentOf(item: WorkItemView): ListRow['comment'] {
  return item.comments.length === 0 ? null : { glyph: CONTROL_GLYPHS.comment, title: item.comments.map((comment) => `${wakeText(comment.at)}\n${comment.text}`).join('\n\n') };
}

/** A multi-line text on one line, for a row. */
function oneLine(text: string): string {
  return text.replace(/\s*\r?\n\s*/g, ' ');
}

/**
 * The approval summary, else the state's headline, each with its age, for line 3 (PRD R27, R58). A state whose turn ended is dimmed; one whose
 * session ended is dimmed, and its tooltip names it the last state (architecture.md § States).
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

  const old = stateStale(state, state.sessionId === null ? null : (item.sessions.find((session) => session.id === state.sessionId) ?? null));
  const { text, full } = clip(state.headline, CAPS.state);
  const title = staleTitle ?? (old === 'session' ? `Last state: ${state.headline}` : old === 'turn' ? `${state.headline}\nAs of the last turn` : full);

  return [{ text: `${text} · ${age(state.at, now)}`, title, tone: stale !== null ? 'warning' : old === null ? null : 'dim' }];
}

/** The latest session, when Switchboard does not run it now. */
export function openOf(item: WorkItemView, windows: string): RowOpen | null {
  // A row with no window opens its focus (PRD R71, R79), and a registered session opens nowhere while it lives in the operator's window (PRD R81).
  if (windowOf(item, windows) === null) {
    return item.focus === null ? null : { type: 'url', url: item.focus };
  }

  const latest = item.sessions.at(-1) ?? null;
  const active = activeSession(item);

  // A session the server attaches to opens its attach terminal, which the server sends the item window for this open, except during a turn that does
  // not wait on the operator (PRD R28, R95).
  if (latest?.view.terminal === 'attach') {
    return active?.state === 'starting' || active?.state === 'running' ? null : { type: 'session', sessionId: latest.id, cwd: latest.cwd, provider: latest.provider };
  }

  // A session with its own terminal opens it in every state.
  if (latest?.view.terminal === 'native' && latest.nativeSessionId !== null) return { type: 'session', sessionId: latest.id, cwd: latest.cwd, provider: latest.provider };

  // A session whose end has not finished may still run; only a provider that resumes its sessions in its CLI opens one.
  if (latest?.nativeSessionId != null && latest.view.resumeArgs !== null && (active === null || (active.released && !active.releasing))) {
    return { type: 'session', sessionId: latest.nativeSessionId, cwd: latest.cwd, provider: latest.provider };
  }

  return null;
}

/** Open in terminal's window for the latest session (PRD R28): `claude attach` in its background process, else a resume; null when none applies. */
function menuTerminal(item: WorkItemView, windows: string): SessionTerminal | null {
  const command = terminalCommand(item);
  const latest = item.sessions.at(-1);

  if (command === null) {
    return null;
  }

  if (latest === undefined) {
    return null;
  }

  if (latest.view.terminal === 'attach') {
    return attachSessionTerminal(item, latest, windows);
  }

  const provider = command['provider'] as Provider;
  const sessionId = String(command['sessionId']);
  const shortId = command['shortId'] as string | null;
  const args = shortId !== null ? ['attach', shortId] : latest.view.resumeArgs;

  if (args === null) {
    return null;
  }

  return { provider, sessionId, cwd: String(command['cwd']), args: [...args], ...terminalName(item, windows, sessionId.slice(0, 8)), handoff: null, active: command['active'] === true, ...terminalFields(latest) };
}

/** A session's attach terminal, named by its Switchboard session ID (PRD R95). */
function attachSessionTerminal(item: WorkItemView, session: WorkItemView['sessions'][number], windows: string): SessionTerminal {
  // Named from the window of this session's folder, so an older held session keeps its terminal after a newer session starts elsewhere.
  const own = { ...item, sessions: item.sessions.slice(0, item.sessions.indexOf(session) + 1) };

  return { provider: session.provider, sessionId: session.id, cwd: session.cwd, args: ['attach', session.id], ...terminalName(own, windows, session.id), handoff: null, active: false, ...terminalFields(session) };
}

/** The fields the session's provider adds to the messages that open its terminal, which the terminal they start reads. */
function terminalFields(session: WorkItemView['sessions'][number]): Pick<SessionTerminal, 'codeMode' | 'execution'> {
  return session.view.terminalFields as Pick<SessionTerminal, 'codeMode' | 'execution'>;
}

/**
 * A session's terminal name and title: the item window's name, else the ticket key, with `suffix`: the session's first eight characters, which
 * are its short ID too, so an attach and a later resume of one session share a window name and another session never takes it, or a Code Mode
 * session's Switchboard session ID.
 */
function terminalName(item: WorkItemView, windows: string, suffix: string): { name: string; title: string } {
  const base = windowOf(item, windows)?.name ?? ticketKey(item.ticket).replace(/[^A-Za-z0-9._-]+/g, '-');
  const name = `${base}-${suffix}`.replace(/[^A-Za-z0-9._-]+/g, '-');

  return { name, title: `${item.ticket.title} · sb:${name}` };
}

/** The controls the server runs; Copy and the controls that open something are in `pastes` and `commands` (PRD R71). */
function serverControls(controls: Control[]): ListRow['controls'] {
  return controls.flatMap((control) =>
    control.message['type'] === 'action' && control.id !== undefined
      ? [
          {
            id: control.id,
            label: control.label,
            glyph: CONTROL_GLYPHS[control.icon],
            action: control.message.action,
            ...(control.confirm === undefined ? {} : { confirm: control.confirm }),
            ...(control.input === undefined ? {} : { input: control.input }),
          },
        ]
      : [],
  );
}

/** The codicons of a pull request badge (git-pull-request), an issue's (github) and another link's (link). */

/** Each group's glyph: bell, eye, play-circle, inbox, pass and clockface. */
const GROUP_GLYPHS: Record<RowGroup, string> = { blocked: '\u{eaa2}', review: '\u{ea70}', progress: '\u{eba6}', unstarted: '\u{eb09}', done: '\u{eba4}', snoozed: '\u{ec75}' };

/**
 * The controls that open something for the row (PRD R57, R59). Copy is in the row's pastes; Show in Source Control is left out, because the
 * item window's Source Control view already holds the worktree (PRD R71).
 */
function windowCommands(controls: Control[]): ListRow['commands'] {
  return controls.flatMap((control) => (['changes', 'terminal', 'history'].includes(String(control.message['type'])) ? [{ label: control.label, glyph: CONTROL_GLYPHS[control.icon], command: control.message }] : []));
}
