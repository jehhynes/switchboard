import { activeSession, adhocLabel, blocksOnYou, groupOf, holdsSlot, retryOffered, reviewOrder, triageLabel, turnOf, waitingInBackground, waitsOnQuestion } from '@volant/domain/list/group';
import type { FlowEvent } from '../flow/flow.js';
import type { SourcePlugin } from '@volant/domain/contract/source';
import type { TicketBlocker } from '@volant/domain/model';
import type { LinkContext } from '@volant/domain/contract/linkKind';
import { builtInSource, folderKey } from '@volant/domain/sources/builtInSources';
import { waitsOnLimit } from '@volant/domain/transitions/limit';
import { knownLinkView } from '@volant/domain/links/linkKinds';
import type { LinkKinds } from '@volant/domain/links/linkKinds';
import { timeAt } from '@volant/shared/time';
import type { Group } from '@volant/shared/list/marks';
import type { Notice, NoticeAction } from './notices.js';
import type { PoolView, Snapshot, WorkItemView } from './snapshot.js';

// Imports only types and browser-safe core modules, so a browser bundle can import it through `@volant/server/rows`.

/** A short age such as `40s`, `5m`, `2h` or `3d`. */
export function age(since: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - since) / 1000));

  if (seconds < 60) {
    return `${seconds}s`;
  }

  const minutes = Math.round(seconds / 60);

  if (minutes < 60) {
    return `${minutes}m`;
  }

  const hours = Math.round(minutes / 60);

  return hours < 48 ? `${hours}h` : `${Math.round(hours / 24)}d`;
}

/** Each control icon's codicon glyph in codicon.ttf, which the list draws; `symbol-file` is Open report's. */
export const CONTROL_GLYPHS = {
  'arrow-circle-up': '\u{ebff}',
  'arrow-down': '\u{ea9a}',
  'arrow-swap': '\u{ebcb}',
  'arrow-up': '\u{eaa1}',
  check: '\u{eab2}',
  clockface: '\u{ec75}',
  comment: '\u{ea6b}',
  'comment-discussion': '\u{eac7}',
  copy: '\u{ebcc}',
  discard: '\u{eae2}',
  edit: '\u{ea73}',
  'debug-restart': '\u{ead2}',
  'debug-stop': '\u{ead7}',
  'diff-multiple': '\u{ec23}',
  'symbol-file': '\u{ea7b}',
  history: '\u{ea82}',
  'issue-reopened': '\u{eb0b}',
  pass: '\u{eba4}',
  play: '\u{eb2c}',
  refresh: '\u{eb37}',
  search: '\u{ea6d}',
  terminal: '\u{ea85}',
  trash: '\u{ea81}',
} as const;

/** A codicon name a control may use; a new one needs its glyph in `CONTROL_GLYPHS`, or the build fails. */
export type ControlIcon = keyof typeof CONTROL_GLYPHS;

/** Operator events offered by row controls, before the page fills required input. */
export type RowOperatorEvent =
  | Extract<FlowEvent, { type: 'start' | 'approve' | 'mark-done' | 'reopen' | 'retry' | 'stop' | 'delete' | 'pick' | 'retriage-pool' | 'restore' | 'customize' }>
  | (Omit<Extract<FlowEvent, { type: 'snooze' }>, 'until'> & { until?: number | null })
  | (Omit<Extract<FlowEvent, { type: 'comment' }>, 'text'> & { text?: string });

/** What Delete asks before it deletes the work item. */
export function deleteConfirm(item: WorkItemView, stops: boolean, keys: SourceKeys): { question: string; detail: string; action: string } {
  const builtIn = builtInSource(item.ticket.source);
  // A session replaced by a reply in an earlier one may still run beside it, and Delete stops both.
  const background = item.sessions.slice(0, -1).filter((one) => one.state !== 'ended' && isStoppableSession(one)).length;
  const running = (stops ? 1 : 0) + background;
  const detail = [
    running === 0 ? null : running === 1 ? 'Its running session is stopped.' : `Its ${running} running sessions are stopped.`,
    `Volant Code deletes the work item, its sessions and its history. The ticket, its worktree and ${item.providerLabels[item.latestProvider] ?? item.latestProvider}'s session files stay.`,
    builtIn === null ? 'The ticket gets a new work item only when it is assigned to you again.' : builtIn.nextWorkItem,
  ];

  return { question: `Delete ${shownKey(item.ticket, keys)}?`, detail: detail.filter((text) => text !== null).join(' '), action: 'Delete' };
}

type ShownSession = WorkItemView['sessions'][number];

/**
 * A session Volant Code runs, held in the terminal holder or on Codex's app-server, including one whose end has not finished or failed, so Stop session
 * stays offered.
 */
export function isStoppableSession(session: ShownSession | null): session is ShownSession & { shortId: string } {
  return session !== null && session.state !== 'starting' && session.shortId !== null && (!session.released || session.releasing);
}

/**
 * A wait the operator answers in the session's terminal, on the page or in its Console tab: a prompt before it starts, a permission
 * prompt, or any wait of a session the server holds.
 */
export function waitsInTerminal(session: ShownSession | null): boolean {
  return session?.view.waitsOn === 'start-prompt' || session?.view.waitsOn === 'permission' || (session?.view.held === true && session.state === 'waiting');
}

/** Character caps for the texts sessions report; the contract asks for less, and a longer text is cut here with its whole in the tooltip. */
export const CAPS = { state: 40, approval: 60, note: 80 } as const;

/** The text cut at `max` characters on a word boundary with an ellipsis, and the whole text for the tooltip when it was cut. */
export function clip(text: string, max: number): { text: string; full: string | null } {
  // Graphemes, not UTF-16 units, so an emoji or an accented letter at the cap is kept whole.
  const graphemes = [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text)].map((segment) => segment.segment);

  if (graphemes.length <= max) {
    return { text, full: null };
  }

  const cut = graphemes.slice(0, max).join('');
  // A cap that falls on a word boundary keeps the whole word before it.
  const space = graphemes[max] === ' ' ? cut.length : cut.lastIndexOf(' ');

  return { text: `${(space > cut.length / 2 ? cut.slice(0, space) : cut).trimEnd()}…`, full: text };
}

/** Time in queue as a whole number of minutes, hours, days or weeks, such as `40m`, `5h`, `3d` or `2w`. */
export function queueTime(since: number, now: number): string {
  const minutes = Math.max(0, Math.floor((now - since) / 60_000));

  if (minutes < 60) {
    return `${minutes}m`;
  }

  const hours = Math.floor(minutes / 60);

  if (hours < 24) {
    return `${hours}h`;
  }

  const days = Math.floor(hours / 24);

  return days < 7 ? `${days}d` : `${Math.floor(days / 7)}w`;
}

export interface Clock {
  since: number;
  /** What the time counts, for the tooltip. */
  label: string;
}

/**
 * The row's time, by group: Blocked on you since the work item entered its status or its session began to wait, Ready for review
 * since it became ready, In progress since the run started, and Unstarted, Snoozed and Done since the ticket's arrival time,
 * stopping at done. A Done row shows its done time instead, with this in the tooltip.
 */
export function clockOf(item: WorkItemView): Clock {
  const group = groupOf(item);

  if (group === 'done') {
    // Never the ticket's arrivedAt: a ticket that returned after the work item was done has a later one.
    return { since: item.arrivedAt ?? item.createdAt, label: 'In your queue from' };
  }

  if (item.ticket.snoozed || group === 'unstarted') {
    return { since: item.ticket.arrivedAt ?? item.createdAt, label: 'In your queue since' };
  }

  if (group === 'blocked') {
    const byStatus = item.status === 'blocked' || item.status === 'failed';

    const latest = item.sessions.at(-1);
    const background = waitingInBackground(item);

    return !byStatus && latest !== undefined && waitsOnQuestion(item)
      ? { since: latest.stateAt, label: 'Waiting since' }
      : !byStatus && background !== null
        ? { since: background.stateAt, label: 'Waiting since' }
        : { since: item.statusAt, label: item.status === 'blocked' ? 'Blocked since' : item.status === 'failed' ? 'Failed since' : 'Waiting since' };
  }

  if (group === 'review') {
    return { since: item.readyAt!, label: 'Ready since' };
  }

  return { since: item.runStartedAt ?? item.statusAt, label: 'Started working' };
}

export function utcText(time: number): string {
  return `${new Date(time).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/** The time in queue and its tooltip; a done row stops at `until`. Null for a pool ticket that has no scope entry. */
export function queuedTime(clock: Clock | null, until: number | null, now: number): { text: string; title: string } | null {
  if (clock === null) {
    return null;
  }

  const title = until === null ? `${clock.label} ${utcText(clock.since)}` : `${clock.label} ${utcText(clock.since)} to ${utcText(until)}`;

  return { text: queueTime(clock.since, until ?? now), title };
}

/** Local midnight on the Monday that starts the week of `time`. */
function weekStart(time: number): number {
  return midnight(time, -((new Date(time).getDay() + 6) % 7));
}

/** The start of Done's list: local midnight on the Monday two weeks before this week's, so Two weeks ago holds a whole week. */
export function doneSince(now: number): number {
  return midnight(weekStart(now), -14);
}

/** Done's date bands: Today, Yesterday, Earlier this week, Last week and Two weeks ago, with weeks starting on Monday. */
export function doneBand(doneAt: number, now: number): string {
  const today = midnight(now);
  const week = weekStart(now);

  if (doneAt >= today) {
    return 'Today';
  }

  if (doneAt >= midnight(now, -1)) {
    return 'Yesterday';
  }

  if (doneAt >= week) {
    return 'Earlier this week';
  }

  return doneAt >= midnight(week, -7) ? 'Last week' : 'Two weeks ago';
}

/** When a Done row was done, in local time: 24-hour `HH:mm` today, else `m/d`. */
export function doneStamp(doneAt: number, now: number): string {
  const date = new Date(doneAt);
  const pad = (value: number) => String(value).padStart(2, '0');

  return doneAt >= midnight(now) ? `${pad(date.getHours())}:${pad(date.getMinutes())}` : `${date.getMonth() + 1}/${date.getDate()}`;
}

/** A Done row's done time, with the done time and scope entry in the tooltip. */
export function doneTime(item: WorkItemView, now: number): { text: string; title: string } {
  const doneAt = item.doneAt ?? item.createdAt;
  const clock = clockOf(item);

  return { text: doneStamp(doneAt, now), title: `Done ${utcText(doneAt)}; ${clock.label.toLowerCase()} ${utcText(clock.since)}` };
}

/** A work item row's time: the done time on an unsnoozed Done row, else the time in queue. */
export function rowTime(item: WorkItemView, now: number): { text: string; title: string } {
  return groupOf(item) === 'done' && !item.ticket.snoozed ? doneTime(item, now) : queuedTime(clockOf(item), item.doneAt, now)!;
}

export type Rating = { immediacy: string | null; severity: string | null } | null;

const RANKS: Record<string, number> = { URGENT: 0, BLOCKING: 1, 'NON-BLOCKING': 2, HIGH: 0, MED: 1, LOW: 2 };

/** Immediacy rank plus severity rank, or null unless both are rated. */
export function rankOf(triage: Rating): number | null {
  const immediacy = triage?.immediacy == null ? undefined : RANKS[triage.immediacy];
  const severity = triage?.severity == null ? undefined : RANKS[triage.severity];

  return immediacy === undefined || severity === undefined ? null : immediacy + severity;
}

/** Priority: a customer blocked now, or high severity. */
export function isPriority(triage: Rating): boolean {
  return (triage?.immediacy != null && triage.immediacy !== 'NON-BLOCKING') || triage?.severity === 'HIGH';
}

/** The priority dot's tooltip on a priority ticket, or null. */
export function priorityTitle(triage: Rating): string | null {
  return isPriority(triage) ? `Urgency: ${triage!.immediacy ?? '?'}   Severity: ${triage!.severity ?? '?'}` : null;
}

/** The playbook a row names: `<namespace>:triage` while triage runs, else the chosen playbook, an ad-hoc work item's origin, or empty before triage. */
export function playbookText(entry: WorkItemView | PoolView, namespaces: Record<string, string>): string {
  if ('status' in entry) {
    return entry.status === 'triaging' ? triageLabel(entry.ticket.source, namespaces) : (entry.playbook ?? (builtInSource(entry.ticket.source)?.originLabels === true || entry.moved ? adhocLabel({ prompted: entry.taskPrompt !== null, interactive: entry.interactive }) : ''));
  }

  // A snoozed ticket is never triaged, so a missing triage is not shown as running.
  return entry.triage !== null && entry.triage.endedAt === null ? triageLabel(entry.ticket.source, namespaces) : (entry.triage?.playbook ?? '');
}

/** The playbook triage chose or the work item runs: none while triage runs, before triage, or for an ad-hoc work item without one. */
export function realPlaybook(entry: WorkItemView | PoolView): string | null {
  if ('status' in entry) {
    return entry.status === 'triaging' ? null : entry.playbook;
  }

  return entry.triage === null || entry.triage.endedAt === null ? null : entry.triage.playbook;
}

/**
 * Line 2's repository: its shown name (`Snapshot.repoNames`), or a folder's last segment where no listed repository holds the folder, with its
 * whole name or folder as the tooltip; null when not known or the primary repository, which rows never name.
 */
export function rowRepo(entry: WorkItemView | PoolView, snapshot: Pick<Snapshot, 'primaryRepo' | 'repoNames'>): { text: string; title: string } | null {
  const repository = entry.repository;

  if (repository === null) {
    return null;
  }

  if ('folder' in repository) {
    // Only Windows reads a backslash as a separator; a POSIX folder name may hold one.
    const separators = process.platform === 'win32' ? /[\\/]+/ : /\/+/;

    return { text: repository.folder.split(separators).filter((one) => one !== '').at(-1) ?? repository.folder, title: repository.folder };
  }

  const { name } = repository;

  return name === snapshot.primaryRepo ? null : { text: snapshot.repoNames[name] ?? name.slice(name.lastIndexOf('/') + 1), title: name };
}

/**
 * Line 2's reference to the ticket in its source, such as `#18941`, with the repository it names left out, since line 2 names that apart; null
 * for a built-in source's ticket, whose `ref` is Volant Code's own number or a schedule's name, and for a ticket without one.
 */
export function externalRef(ticket: { source: string; ref: string }): string | null {
  if (builtInSource(ticket.source) !== null || ticket.ref === '') {
    return null;
  }

  return /^[\w.-]+\/[\w.-]+(#\d+)$/.exec(ticket.ref)?.[1] ?? ticket.ref;
}

/**
 * What starts a source's ticket keys in place of its name, by source name: the declared `keyLabel` of the kind a source is named after, such as
 * `gh` for `github` (`keyLabelsOf`).
 */
export type KeyLabels = Readonly<Record<string, string>>;

/** Each registered source kind's key label, for the source named after the kind. */
export function keyLabelsOf(plugins: readonly Pick<SourcePlugin, 'kind' | 'keyLabel'>[]): KeyLabels {
  return Object.fromEntries(plugins.flatMap((plugin) => (plugin.keyLabel === undefined ? [] : [[plugin.kind, plugin.keyLabel]])));
}

export function sourceLabel(source: string, labels: KeyLabels): string {
  return labels[source] ?? source;
}

/**
 * The ticket's source and stored key, such as `gh 18941` or `gh acme/widgets-dashboard#63`. It does not change with labels, so it names
 * item windows' workspace files; rows show {@link shownKey}.
 */
export function ticketKey(ticket: { source: string; sourceKey: string; repoRoot?: string }, labels: KeyLabels): string {
  return `${sourceLabel(ticket.source, labels)} ${ticket.sourceKey}`;
}

/** How keys name their source, without shortening repositories' keys. */
export interface SourceKeys {
  labels: KeyLabels;
}

/** How rows name sources and shorten repository keys, from the server's snapshot. */
export interface RepoKeys extends SourceKeys {
  /** Each source's default repository, `owner/name` in lowercase, or empty. */
  defaultRepositories: Record<string, string>;
  /** Each other repository's short name: its label, such as `dash`, else its name when no other owner's repository shares it. */
  prefixes: Record<string, string>;
}

/**
 * An issue's key as rows show it: `<source label> <n>` in the source's default repository (`gh 18941`), `<prefix> <n>` in a repository
 * with a short name (`dash 63`, `widgets-dashboard 63`), else `owner/name#n`. A link names an issue in any source's default repository by that
 * source's label, the source's own first.
 */
export function issueKey(source: string, repo: string, number: string, keys: RepoKeys, link = false): string {
  const defaultRepository = sourceOfDefaultRepository(source, repo, keys, link);
  const prefix = keys.prefixes[repo];

  return defaultRepository !== undefined ? `${sourceLabel(defaultRepository, keys.labels)} ${number}` : prefix === undefined ? `${repo}#${number}` : `${prefix} ${number}`;
}

/** The source whose label {@link issueKey} names an issue by, a GitHub source, or undefined where a prefix or `owner/name` names it. */
export function sourceOfDefaultRepository(source: string, repo: string, keys: RepoKeys, link = false): string | undefined {
  return repo === (keys.defaultRepositories[source] ?? '') ? source : link ? Object.keys(keys.defaultRepositories).find((name) => repo !== '' && keys.defaultRepositories[name] === repo) : undefined;
}

/** The ticket's key as rows show it: {@link issueKey} for another repository's issue where `keys` shorten them, else {@link ticketKey}. */
export function shownKey(ticket: { source: string; sourceKey: string; repoRoot?: string }, keys: SourceKeys | RepoKeys): string {
  const folder = folderKey(ticket);

  if (folder !== null) {
    return folder;
  }

  const qualified = /^([\w.-]+\/[\w.-]+)#(\d+)$/.exec(ticket.sourceKey);

  return qualified === null || !('prefixes' in keys) ? ticketKey(ticket, keys.labels) : issueKey(ticket.source, qualified[1]!, qualified[2]!, keys);
}

/** The prompt a session waits on in its terminal before it starts, or a held session's permission prompt there, for line 3. */
export function startPromptText(item: WorkItemView): { text: string; title: string }[] {
  const session = activeSession(item);
  const asks = session?.view.pending.find((one) => one.shape === 'terminal-prompt')?.asks ?? null;

  if (session === null || asks === null) {
    return [];
  }

  if (session.view.waitsOn === 'start-prompt') {
    return [{ text: 'Waits for you in its terminal before starting', title: `${asks} Answer it on the page or in its Console tab.` }];
  }

  return isStoppableSession(session) && session.view.waitsOn === 'permission'
    ? [{ text: 'Waits for your permission in its terminal', title: `${asks} Answer it on the page or in its Console tab; stopping the session would drop the prompt.` }]
    : [];
}

/** Each reason a queued row has not started, with what ends it, for the tooltip. */
export function waitTexts(item: WorkItemView): { text: string; title: string }[] {
  return item.waits.map((wait) => {
    switch (wait.kind) {
      case 'slot':
        return { text: `Waits to start · ${wait.used} of ${wait.limit} sessions running`, title: `Volant Code starts at most ${wait.limit} sessions at once (Settings › Sessions); this one starts when fewer are running.` };
      case 'session': {
        const owner = wait.ownItem ? 'its session' : wait.playbook ?? 'the ad-hoc session';

        return { text: `Waits for ${owner} to finish its turn`, title: `Session ${wait.shortId ?? wait.sessionId} on this ticket is running or waiting on a question. This starts when its turn ends.` };
      }
      case 'snoozed':
        return { text: 'Starts after the snooze ends', title: 'The ticket is snoozed.' };
      case 'blockers':
        return { text: `Starts when ${refList(wait.blockers)} ${wait.blockers.length === 1 ? 'closes' : 'close'}`, title: blockersTitle(wait.blockers) };
      case 'limit':
        return { text: `Starts when the usage limit resets, ${limitTime(wait.until, null)}`, title: `A ${item.providerLabels[wait.provider] ?? wait.provider} session stopped at a usage limit, so new ${item.providerLabels[wait.provider] ?? wait.provider} sessions wait until it resets at ${limitTime(wait.until, null, true)}.` };
    }
  });
}

/** A limit in words: a usage limit waits for its quota to reset, a throttle for the provider to accept requests again. */
function limitWord(limit: { kind?: string }): string {
  return limit.kind === 'throttle' ? 'Rate limited' : 'Usage limit';
}

/** A limit's time (`timeAt`): `1:20 PM` on `now`'s day, else with the day, `Mon, Nov 30, 4:00 AM`, as `full` always gives it. */
export function limitTime(at: number, now: number | null, full = false): string {
  return timeAt(at, now ?? at, full || now === null ? 'dated' : 'auto');
}

/**
 * Line 3's limit text for a work item whose latest session stopped at a usage or rate limit: when it resumes, the
 * reset its CLI waits for itself, else the server's next attempt; for a session the operator continues, when the limit resets.
 */
export function limitTexts(item: WorkItemView, now: number): { text: string; title: string }[] {
  const session = item.sessions.at(-1);
  const limit = session?.rateLimit;

  if (session === undefined || limit == null) {
    return [];
  }

  const lines = [limit.message ?? (limit.kind === 'throttle' ? 'The provider is limiting requests.' : 'The session stopped at a usage limit.')];

  // A session Volant Code does not hold, such as one an earlier server ran outside the holder, has nothing to continue; its blocked setup shows the
  // reset until it passes, while Retry is offered.
  if (!session.view.held) {
    return session.kind !== 'setup' || limit.resetsAt === null || limit.resetsAt <= now || item.status !== 'blocked' || !retryOffered(item) ? [] : [{ text: `${limitWord(limit)} · resets ${limitTime(limit.resetsAt, now)}`, title: [...lines, 'Retry worktree setup after the reset.'].join('\n') }];
  }

  if (!waitsOnLimit(session)) {
    return [];
  }

  const attempts = limit.attempts === 0 ? [] : [`Volant Code sent continue ${limit.attempts} ${limit.attempts === 1 ? 'time' : 'times'}.`];

  if (limit.cli && item.limitContinues !== null && limit.resetsAt !== null && limit.attempts === 0) {
    return [{ text: `${limitWord(limit)} · resumes ${limitTime(limit.resetsAt, now)}`, title: [...lines, `${item.limitContinues} after the reset; Volant Code continues it at ${limitTime(limit.nextAt, now)} if it has not.`].join('\n') }];
  }

  const verb = limit.resetsAt === null || limit.attempts > 0 ? 'retries' : 'resumes';

  return [{ text: `${limitWord(limit)} · ${verb} ${limitTime(limit.nextAt, now)}`, title: [...lines, `Volant Code continues it at ${limitTime(limit.nextAt, now, true)}.`, ...attempts].join('\n') }];
}

/** The open issues blocking a ticket whose work has not queued, for line 3 of an open work item's or pool ticket's row. */
export function blockerTexts(ticket: { blockers: TicketBlocker[] }, status: string | null): { text: string; title: string }[] {
  const blockers = ticket.blockers;

  // A queued row names them as a wait reason (waitTexts), and a done row needs no warning.
  return blockers.length === 0 || status === 'queued' || status === 'done' ? [] : [{ text: `${blockers.length === 1 ? 'Blocker' : 'Blockers'}: ${refList(blockers)}`, title: `${blockersTitle(blockers)}\nA start waits until ${blockers.length === 1 ? 'it closes' : 'they close'}.` }];
}

/** `#12`, `#12 and #15`, or `#12, #15 and #20`. */
function refList(blockers: TicketBlocker[]): string {
  const refs = blockers.map((blocker) => blocker.ref);

  return refs.length === 1 ? refs[0]! : `${refs.slice(0, -1).join(', ')} and ${refs.at(-1)!}`;
}

function blockersTitle(blockers: TicketBlocker[]): string {
  return ['Open issues that block this one:', ...blockers.map((blocker) => `${blocker.ref} ${blocker.title}`)].join('\n');
}

/**
 * The left stripe of an unsnoozed row on the operator's turn: `error` when failed, `warning` when blocked or asking a question,
 * `turn` when work waits for the operator's review or approval; null on the agent's turn and elsewhere.
 */
export function stripeOf(item: WorkItemView): 'error' | 'warning' | 'turn' | null {
  if (item.ticket.snoozed || turnOf(item) !== 'operator') {
    return null;
  }

  if (blocksOnYou(item)) {
    return item.status === 'failed' ? 'error' : 'warning';
  }

  return 'turn';
}

/** How long a running session goes without a state before the list colours the state's age. */
export const STALE_STATE_MS = 30 * 60_000;

/**
 * When a running work item's session last set a state, or began running if it has set none since: null unless the row is stale. A
 * state from before a new session or a wait does not count against the current run.
 */
export function staleSince(item: WorkItemView, now: number): number | null {
  const session = activeSession(item);

  if (!holdsSlot(item) || item.ticket.snoozed || session?.state !== 'running') {
    return null;
  }

  const since = Math.max(item.state?.at ?? -Infinity, item.runStartedAt ?? -Infinity, session.stateAt);

  return now - since >= STALE_STATE_MS ? since : null;
}

/**
 * Unstarted work items and pool tickets together: by importance rank, an unrated one counting as rank 2, then oldest first
 * by the source's sort time or the work item's creation.
 */
export function unstartedOrder(items: WorkItemView[], pool: PoolView[]): (WorkItemView | PoolView)[] {
  const key = (entry: WorkItemView | PoolView) => {
    const since = entry.ticket.sortAt ?? ('createdAt' in entry ? entry.createdAt : Infinity);

    return [rankOf(entry.triage) ?? 2, since] as const;
  };

  return [...items, ...pool].sort((a, b) => {
    const [rankA, sinceA] = key(a);
    const [rankB, sinceB] = key(b);

    return rankA - rankB || (sinceA === sinceB ? 0 : sinceA < sinceB ? -1 : 1);
  });
}

/** A snoozed ticket shows as one row: its pool entry, else its open work item, else its latest one. */
function snoozedRows(items: WorkItemView[]): WorkItemView[] {
  const rows = new Map<number, WorkItemView>();

  for (const item of items) {
    const shown = rows.get(item.ticketId);

    if (shown === undefined || (shown.status === 'done' && (item.status !== 'done' || item.id > shown.id))) {
      rows.set(item.ticketId, item);
    }
  }

  return items.filter((item) => rows.get(item.ticketId) === item);
}

export type RowGroup = Group | 'snoozed';

export const GROUP_TITLES: Record<RowGroup, string> = {
  blocked: 'Blocked on you',
  review: 'Ready for review',
  progress: 'In progress',
  unstarted: 'Not started',
  done: 'Done',
  snoozed: 'Snoozed',
};

/** What an empty group says; Blocked on you is hidden when empty, and Done and Snoozed say nothing. */
export const GROUP_EMPTY: Partial<Record<RowGroup, string>> = {
  review: 'Nothing to review. Finished work appears here for you to check.',
  progress: 'Nothing in progress. Work appears here while its session runs.',
  unstarted: 'Nothing to start. New work items wait here until their session starts.',
};

/**
 * The rows the list shows, by group, each in list order: Blocked on you oldest wait first, Ready for review by the
 * operator's position or readyAt, In progress oldest run first.
 */
export function listGroups(snapshot: Snapshot): Record<RowGroup, (WorkItemView | PoolView)[]> & { done: WorkItemView[] } {
  const groups: Record<Group, WorkItemView[]> = { blocked: [], review: [], progress: [], unstarted: [], done: [] };
  const snoozedPool = snapshot.pool.filter((entry) => entry.ticket.snoozed);
  // A pool row stands for its ticket, whose work items are all done.
  const pooledTickets = new Set(snoozedPool.map((entry) => entry.ticket.id));
  const snoozedItems = snoozedRows(snapshot.workItems.filter((item) => item.ticket.snoozed && !pooledTickets.has(item.ticketId)));

  for (const item of snapshot.workItems) {
    if (!item.ticket.snoozed) {
      groups[groupOf(item)].push(item);
    }
  }

  return {
    ...groups,
    blocked: groups.blocked.sort((a, b) => clockOf(a).since - clockOf(b).since || a.id - b.id),
    review: groups.review.sort(reviewOrder),
    progress: groups.progress.sort((a, b) => clockOf(a).since - clockOf(b).since || a.id - b.id),
    done: groups.done.sort((a, b) => (b.doneAt ?? b.createdAt) - (a.doneAt ?? a.createdAt) || b.id - a.id),
    unstarted: unstartedOrder(groups.unstarted, snapshot.pool.filter((entry) => !entry.ticket.snoozed)),
    snoozed: [...snoozedItems, ...snoozedPool],
  };
}

/** Local midnight `days` days after the day of `time`. */
function midnight(time: number, days = 0): number {
  const date = new Date(time);

  return new Date(date.getFullYear(), date.getMonth(), date.getDate() + days).getTime();
}

/**
 * The settings, playbook, hook and source errors as the bell's notices: none can be dismissed, since each clears once fixed.
 */
export function errorNotices(snapshot: Snapshot): Notice[] {
  const settings: NoticeAction = { kind: 'settings', label: 'Open Settings' };
  const error = (id: string, text: string, action?: NoticeAction): Notice => ({ id, class: 'action', text, dismiss: null, ...(action === undefined ? {} : { action }) });

  return [
    ...(snapshot.errors.settings === null ? [] : [error('settings', `Settings: ${snapshot.errors.settings}`, settings)]),
    ...snapshot.errors.playbooks.map((text) => error(`playbook:${text.split(': ')[0]}`, `Playbook ${text}`, settings)),
    ...(snapshot.errors.hooks === null ? [] : [error('hooks', `Hooks: ${snapshot.errors.hooks}`)]),
    ...Object.entries(snapshot.errors.sources).map(([name, text]) => error(`source:${name}`, `${name}: ${text}`, { kind: 'poll', label: 'Check again' })),
  ];
}

/** That this server moved settings.json's repo roots into `repos`, until dismissed or the server stops. */
export function movedNotices(snapshot: Pick<Snapshot, 'reposMoved'>): Notice[] {
  return snapshot.reposMoved === true ? [{ id: 'repos-moved', class: 'action', text: 'Repo roots moved to Settings › Repositories.', dismiss: 'memory', action: { kind: 'settings', label: 'Open Settings' } }] : [];
}

/** What an unconfigured Volant Code folder is missing, said plainly, as the bell's notices; each clears once configured. */
export function setupNotices(snapshot: Snapshot): Notice[] {
  // The path is joined with the separator the folder already uses.
  const settings = `${snapshot.configDir}${snapshot.configDir.includes('\\') ? '\\' : '/'}settings.json`;
  const open: NoticeAction = { kind: 'settings', label: 'Open Settings' };
  const notice = (id: string, text: string, action?: NoticeAction): Notice => ({ id, class: 'action', text, dismiss: null, ...(action === undefined ? {} : { action }) });

  return [
    ...(snapshot.sources.length > 0
      ? []
      : snapshot.sourceStates.length > 0
        ? [notice('setup:sources', 'No source is on. Turn one on in the list header.')]
        : [notice('setup:sources', `No source is configured. Add one in ${settings}.`, open)]),
    ...(snapshot.playbooks.length === 0 ? [notice('setup:playbooks', `No task playbooks are loaded. Add them under playbooks in ${settings}.`, open)] : []),
  ];
}

/** What a link's view needs from the row of `ticket`: the link's label, and repositories' keys as the row names them. */
export function linkContext(ticket: { source: string }, keys: RepoKeys, label: string): LinkContext {
  return { label, repoKey: (repo, number) => ({ key: issueKey(ticket.source, repo, number, keys, true), defaultRepository: sourceOfDefaultRepository(ticket.source, repo, keys, true) !== undefined }) };
}

/** The row's links of one of `kinds`, such as `PR #<n>` and {@link issueKey}, as the row's menu names them. */
export function linkedKeys(entry: WorkItemView | PoolView, kinds: LinkKinds, repoKeys: RepoKeys): string[] {
  const keys = entry.links.flatMap((link) => knownLinkView(kinds, link.target, linkContext(entry.ticket, repoKeys, link.label))?.rowLabel ?? []);

  // A link to the ticket itself repeats its key.
  return [...new Set(keys)].filter((key) => key !== shownKey(entry.ticket, repoKeys));
}

/** What Go to Work Item matches besides the title and branch: the key, linked pull requests and issues, playbook and group. */
export function searchDescription(entry: WorkItemView | PoolView, group: RowGroup, namespaces: Record<string, string>, kinds: LinkKinds, repoKeys: RepoKeys): string {
  return [shownKey(entry.ticket, repoKeys), ...linkedKeys(entry, kinds, repoKeys), playbookText(entry, namespaces), GROUP_TITLES[group]].filter((part) => part !== '').join(' · ');
}
