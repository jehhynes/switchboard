import { SESSION_ICONS, SESSION_TONES, sessionIcon } from '@switchboard/core/group';
import type { IconTone, SessionIcon } from '@switchboard/core/group';
import { timeAt } from '@switchboard/core/time';
import type { ArtifactView, ItemView, PageGroup, PageHeader, PageRow, QuestionsView, ScopeView, SessionView, StateView } from '@switchboard/protocol';
import type { PageEvent, PageTabs } from '@switchboard/protocol/events';

/**
 * What the page shows, kept from its conversation stream (architecture.md § Web page): composed from the connection, list, session and web
 * settings slices and the documents' part, for the features that still read it whole.
 */
export interface PageState {
  /** The page key the server gave in `hello`, which every command names. */
  key: string | null;
  connected: boolean;
  readonly groups: readonly PageGroup[];
  /** What the list's header shows: the sources of the server's list header; null before the server sent it. */
  header: PageHeader | null;
  /** The selected work item's group, its current session and what it shows; null before the page selected one. */
  scope: ScopeView | null;
  session: SessionView | null;
  readonly items: readonly Readonly<ItemView>[];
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

const newestFirst = (artifacts: ArtifactView[]): ArtifactView[] => [...artifacts].sort((a, b) => b.updatedAt - a.updatedAt || a.path.localeCompare(b.path));

/** What the page keeps for its artifact and file tabs from its stream, which no slice holds yet. */
export type PageDocuments = Pick<PageState, 'artifacts' | 'artifactsDir' | 'tabs'>;

/** The documents' part after one event of the stream; `scope` is the page's scope, whose work item's `tabs` events it takes. */
export function applyDocuments(documents: PageDocuments, event: PageEvent, scope: ScopeView | null): PageDocuments {
  switch (event.type) {
    case 'hello':
      return {
        artifacts: newestFirst(event.artifacts ?? []),
        artifactsDir: event.artifactsDir ?? null,
        tabs: event.scope?.workItemId == null ? null : { workItemId: event.scope.workItemId, tab: event.tabs?.tab ?? null, closed: event.tabs?.closed ?? [] },
      };
    case 'artifact': {
      const rest = documents.artifacts.filter((one) => one.path !== event.artifact.path);

      return { ...documents, artifacts: event.removed === true ? rest : newestFirst([...rest, event.artifact]) };
    }
    case 'tabs':
      return event.workItemId === scope?.workItemId ? { ...documents, tabs: { workItemId: event.workItemId, tab: event.tabs.tab, closed: event.tabs.closed, ...(event.opId === undefined ? {} : { opId: event.opId }) } } : documents;
    default:
      return documents;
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
