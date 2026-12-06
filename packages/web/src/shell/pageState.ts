import { SESSION_ICONS, SESSION_TONES, sessionIcon } from '@switchboard/core/group';
import type { IconTone, SessionIcon } from '@switchboard/core/group';
import { timeAt } from '@switchboard/core/time';
import type { ArtifactView, ItemView, PageGroup, PageHeader, PageRow, QuestionsView, ScopeView, SessionView, StateView } from '@switchboard/protocol';
import type { PageEvent, PageTabs } from '@switchboard/protocol/events';

/** What the page shows, kept from its conversation stream (architecture.md § Web page). */
export interface PageState {
  /** The page key the server gave in `hello`, which every command names. */
  key: string | null;
  connected: boolean;
  groups: PageGroup[];
  /** What the list's header shows: the sources of the server's list header; null before the server sent it. */
  header: PageHeader | null;
  /** The selected work item's group, its current session and what it shows; null before the page selected one. */
  scope: ScopeView | null;
  session: SessionView | null;
  items: ItemView[];
  more: boolean;
  /** The state History shows at its top (architecture.md § States). */
  state: StateView | null;
  artifacts: ArtifactView[];
  /**
   * The tabs the server keeps for the selected work item (`page-tabs`), from its `hello` and each `tabs` event: the tab kept as the operator's
   * choice for every device, null for none, and the artifact tabs closed on every device, with the `opId` of this page's request a `tabs` event
   * answers; null before a `hello` with a work item.
   */
  tabs: { workItemId: number; tab: PageTabs['tab']; closed: PageTabs['closed']; opId?: string } | null;
  /** The work item's artifact folder from `hello`, against which an artifact's pictures outside it are read; null or absent when it has none. */
  artifactsDir?: string | null;
  unread: number;
  /** The session's questions as the server keeps them (PRD R103): the open count, the oldest open card and the card drafts; null before the server sent them. */
  questions: QuestionsView | null;
  /** Fold reply details (`web.foldReplyDetails`) and Show message times and notes (`web.messageTimes`), from the `hello` and each `settings` event. */
  foldReplyDetails: boolean;
  messageTimes: boolean;
  iframeBrowser?: boolean;
}

export const EMPTY: PageState = { key: null, connected: false, groups: [], header: null, scope: null, session: null, items: [], more: false, state: null, artifacts: [], tabs: null, unread: 0, questions: null, foldReplyDetails: false, messageTimes: false };

/** In the transcript first, in its line order; then what is not in it yet, in the order first seen. */
function place(item: ItemView): [number, number] {
  return [item.provisional ? 1 : 0, item.ord];
}

function upsert(items: ItemView[], item: ItemView): ItemView[] {
  const rest = items.filter((other) => other.id !== item.id);
  const [group, ord] = place(item);
  const at = rest.findIndex((other) => {
    const [otherGroup, otherOrd] = place(other);

    return otherGroup > group || (otherGroup === group && otherOrd > ord);
  });

  return at === -1 ? [...rest, item] : [...rest.slice(0, at), item, ...rest.slice(at)];
}

const notSent = (item: ItemView): boolean => item.type === 'message' && item.delivery === 'not-sent';

const newestFirst = (artifacts: ArtifactView[]): ArtifactView[] => [...artifacts].sort((a, b) => b.updatedAt - a.updatedAt || a.path.localeCompare(b.path));

/**
 * The groups without Open in VS Code, the open with no file, which the server runs with `row-command`, for a paired device's page (PRD R126):
 * VS Code starts on the computer that runs the server, where the operator using the device is not, and a phone or tablet cannot run it.
 */
export function withoutVsCode(groups: PageGroup[]): PageGroup[] {
  return groups.map((group) => ({ ...group, rows: group.rows.map((row) => (row.opens.some((one) => one.file === undefined) ? { ...row, opens: row.opens.filter((one) => one.file !== undefined) } : row)) }));
}

/** The state after one event of the stream; `hello` starts the conversation from empty. A paired device's page (`local` false) keeps no Open in VS Code. */
export function applyEvent(state: PageState, event: PageEvent, local = true): PageState {
  const groups = (listed: PageGroup[] | undefined): PageGroup[] => (listed === undefined ? state.groups : local ? listed : withoutVsCode(listed));

  switch (event.type) {
    case 'hello':
      return {
        ...state,
        key: event.key ?? state.key,
        connected: true,
        groups: groups(event.groups),
        header: event.header ?? state.header,
        scope: event.scope ?? null,
        session: event.sessions?.find((one) => one.current) ?? null,
        items: (event.items ?? []).filter((item) => !notSent(item)),
        more: event.more === true,
        state: event.state ?? null,
        artifacts: newestFirst(event.artifacts ?? []),
        artifactsDir: event.artifactsDir ?? null,
        tabs: event.scope?.workItemId == null ? null : { workItemId: event.scope.workItemId, tab: event.tabs?.tab ?? null, closed: event.tabs?.closed ?? [] },
        unread: event.unread ?? 0,
        questions: event.questions ?? null,
        foldReplyDetails: event.settings?.foldReplyDetails ?? state.foldReplyDetails,
        messageTimes: event.settings?.messageTimes ?? state.messageTimes,
        iframeBrowser: event.settings?.iframeBrowser === true,
      };
    case 'list':
      return { ...state, groups: groups(event.groups), header: event.header ?? state.header };
    case 'scope':
      return { ...state, scope: event.scope ?? null };
    case 'work-item':
      return state.scope === null ? state : { ...state, scope: { ...state.scope, workItem: event.workItem } };
    case 'session':
      return event.session.id === state.scope?.sessionId ? { ...state, session: event.session } : state;
    case 'message':
      return { ...state, items: notSent(event.message) ? state.items.filter((item) => item.id !== event.message.id) : upsert(state.items, event.message) };
    case 'reply':
      return { ...state, items: upsert(state.items, event.reply) };
    case 'state':
      // The server sends each window the state of its own scope, and a new scope with a new `hello`.
      return { ...state, state: event.state };
    case 'artifact': {
      const rest = state.artifacts.filter((one) => one.path !== event.artifact.path);

      return { ...state, artifacts: event.removed === true ? rest : newestFirst([...rest, event.artifact]) };
    }
    case 'unread': {
      const entry = state.scope?.workItem ?? null;
      const scope = state.scope === null || entry?.workItemId !== event.workItemId ? state.scope : { ...state.scope, workItem: { ...entry, unread: event.count } };

      // The count is the current session's, so it does not change the shown count of an earlier session.
      return { ...state, scope, unread: event.workItemId === state.scope?.workItemId && state.scope?.earlier !== true ? event.count : state.unread };
    }
    case 'tabs':
      return event.workItemId === state.scope?.workItemId ? { ...state, tabs: { workItemId: event.workItemId, tab: event.tabs.tab, closed: event.tabs.closed, ...(event.opId === undefined ? {} : { opId: event.opId }) } } : state;
    case 'questions':
      return event.questions.sessionId === state.scope?.sessionId ? { ...state, questions: withShown(state, event.questions) } : state;
    case 'settings':
      return { ...state, foldReplyDetails: event.settings?.foldReplyDetails === true, messageTimes: event.settings?.messageTimes === true, iframeBrowser: event.settings?.iframeBrowser === true };
    default:
      return state;
  }
}

/** The page's title: "(2) Switchboard" while the Blocked on you group holds two work items, else "Switchboard". */
export function pageTitle(groups: readonly PageGroup[]): string {
  const needs = groups.find((group) => group.key === 'blocked')?.rows.length ?? 0;

  return needs === 0 ? 'Switchboard' : `(${needs}) Switchboard`;
}

/** The list's row of the selected work item, which carries its actions; null before a select or while the list lacks it. */
export function selectedRow(state: PageState): PageRow | null {
  const id = state.scope?.workItemId ?? null;

  return id === null ? null : (state.groups.flatMap((group) => group.rows).find((row) => row.workItemId === id) ?? null);
}

/** A link as the page opens it: an http or https URL, normalised by the URL parser; null for any other URL, so a row's link never runs a script or opens a file. */
export function tabUrl(url: string): string | null {
  let parsed: URL;

  try {
    parsed = new URL(url);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  return parsed.href;
}

/** The URL of a row's ticket (`ticket`) or of its link by index, or null when the row has no such link. */
export function rowLink(row: PageRow, which: string): string | null {
  if (which === 'ticket') {
    return row.url === '' ? null : row.url;
  }

  return /^\d+$/.test(which) ? (row.links[Number(which)]?.url ?? null) : null;
}

/** Older items a `history` page brought, before those shown. */
export function withEarlier(state: PageState, items: ItemView[], more: boolean): PageState {
  const known = new Set(state.items.map((item) => item.id));

  return { ...state, items: [...items.filter((item) => !known.has(item.id) && !notSent(item)), ...state.items], more };
}

/** The session state's codicon and its words. */
export function stateIcon(state: SessionView['state'] | null | undefined, waitingFor: SessionView['waitingFor'] = null, limit: SessionView['limit'] = null): { icon: string; text: string; tone: IconTone } {
  // A session waiting for a usage limit to reset (architecture.md § Rate limits).
  if (limit != null) {
    const when = timeAt(limit.until, Date.now());

    return { icon: SESSION_ICONS.limited, text: `${limit.throttle === true ? 'Rate limited' : 'Usage limit'} · ${limit.retry ? 'retries' : 'resumes'} ${when}`, tone: SESSION_TONES.limited };
  }

  const kind = sessionIcon(state, waitingFor);

  return { icon: SESSION_ICONS[kind], text: SESSION_WORDS[kind], tone: SESSION_TONES[kind] };
}

/** Each session icon in words. */
const SESSION_WORDS: Record<SessionIcon, string> = {
  question: 'Waiting for your answer',
  limited: 'Usage limit',
  permission: 'Waiting for permission',
  running: 'Working',
  idle: 'Idle',
  failed: 'Failed',
  starting: 'Starting',
  ended: 'Ended',
  none: 'No session',
};

/**
 * The server's new questions, with the cards and answers it sent before for items the page still shows but retention has since deleted on the
 * server, so a reply on the page keeps its card and an answer its link to it.
 */
function withShown(state: PageState, next: QuestionsView): QuestionsView {
  const before = state.questions?.sessionId === next.sessionId ? state.questions : null;
  const shown = new Set(state.items.flatMap((item) => (item.withdrawn ? [] : [item.id])));
  const sent = new Set(next.cards.map((card) => card.key));
  const cards = (before?.cards ?? []).filter((card) => shown.has(card.replyId) && !sent.has(card.key));
  const answers = Object.entries(before?.answers ?? {}).filter(([messageId]) => shown.has(messageId) && next.answers[messageId] === undefined);

  return cards.length === 0 && answers.length === 0 ? next : { ...next, cards: [...cards, ...next.cards], answers: { ...Object.fromEntries(answers), ...next.answers } };
}
