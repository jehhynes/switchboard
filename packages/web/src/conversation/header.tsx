// The conversation's header (architecture.md § Web page): the dropdown of the selected work item's conversations, the row's actions, and the
// tabs under it or the switch atop the side column.
import type { ComponentChildren, VNode } from 'preact';
import { providerMark } from '@switchboard/conversation/providerIcons';
import { selectedEntry, selectedRow, stateIcon } from '../shell/model.js';
import type { PageState } from '../shell/model.js';
import { ago, LINK_LABEL_MAX, rowKey } from '../tabs/render.js';
import type { View } from '../tabs/render.js';
import { stripContent, UnreadDot } from '../tabs/strip.js';
import type { TabStripOptions } from '../tabs/strip.js';
import { ConnectionDot } from '../connection/connectionView.js';
import { trusted } from '../markdown/trusted.js';
import type { PageAction, PageRow } from '@switchboard/protocol';

/** The most links the menu lists by themselves; more go in its Open link submenu. */
const MENU_LINKS = 2;

/** A link's menu label, cut to `LINK_LABEL_MAX` with an ellipsis. */
function clipLabel(label: string): string {
  return label.length > LINK_LABEL_MAX ? `${label.slice(0, LINK_LABEL_MAX - 1).trimEnd()}…` : label;
}

/** A codicon with its words as tooltip and name; a session state's, with its tone, is drawn small and muted unless it needs attention. */
export function Codicon({ icon, text, tone }: { icon: string; text: string; tone?: string }) {
  const [name, modifier] = icon.split('~');

  return <span class={`codicon codicon-${name}${modifier === undefined ? '' : ` codicon-modifier-${modifier}`}${tone === undefined ? '' : ` state-icon tone-${tone}`}`} title={text} role="img" aria-label={text}></span>;
}

const Separator = () => <li class="menu-separator" role="separator"></li>;

/**
 * A row's menu, as rows of a `menu` list (architecture.md § Web page), grouped: the main control, the work controls, the
 * state controls, Add comment…, the order controls, what the row opens (Copy, several drafts in a Copy submenu, Open in VS Code and Open report, History for a work item's row, Open ticket and its
 * links, more than two of them in an Open link submenu), then the controls that ask first; empty when the row offers none. Each item names its
 * row, so a pool ticket's menu in the list runs as the header's does.
 */
/** Whether a row's actions wait: one is running, or the page is offline and could not send it (the operator's decision: no queue). */
const waiting = (view: Pick<View, 'acting' | 'connection'>): boolean => view.acting || (view.connection != null && view.connection.tone !== 'live');

/** Why a row's action waits while offline, as its tooltip. */
const offlineTitle = (view: Pick<View, 'connection'>): string | undefined => (view.connection != null && view.connection.tone !== 'live' ? 'This cannot be done while offline.' : undefined);

export function menuRows(row: PageRow, view: Pick<View, 'acting' | 'linkMenu' | 'copyMenu' | 'connection'>): VNode[] {
  const actions = row.actions;
  const pastes = row.pastes;
  const commands = row.opens;
  const key = rowKey(row);
  const item = (attrs: Record<string, string>, icon: string | null, label: string, after: ComponentChildren = null, classes = ''): VNode => (
    <li role="none">
      <button type="button" class={`menu-row${classes === '' ? '' : ` ${classes}`}`} role="menuitem" data-row={key} {...attrs} disabled={waiting(view)} title={offlineTitle(view) ?? attrs['title']}>
        <span class="menu-gutter" aria-hidden="true">{icon === null ? null : <span class={`codicon codicon-${icon}`}></span>}</span>
        <span class="title">{label}</span>
        {after}
      </button>
    </li>
  );
  const act = (action: PageAction): VNode => item({ 'data-action': 'row-action', 'data-label': action.label }, action.icon, action.label);
  const grouped = (group: PageAction['group']): VNode[] => actions.filter((one) => one.group === group).map(act);
  // A link's label can be free text a session reported, so a long one is cut, whole in its tooltip.
  const link = (which: string, label: string, icon: string | null, classes = ''): VNode =>
    item({ 'data-action': 'open-link', 'data-link': which, ...(label.length > LINK_LABEL_MAX ? { title: label } : {}) }, icon, clipLabel(label), null, classes);
  const submenu = [
    item({ 'data-action': 'link-menu', 'aria-haspopup': 'true', 'aria-expanded': String(view.linkMenu) }, 'link-external', 'Open link', <span class={`codicon codicon-chevron-${view.linkMenu ? 'down' : 'right'}`} aria-hidden="true"></span>),
    ...(view.linkMenu ? row.links.map((one, index) => link(String(index), one.label, null, 'submenu-row')) : []),
  ];
  // One draft copies at once; several open a Copy submenu of their labels.
  const copy =
    pastes.length === 1
      ? [item({ 'data-action': 'row-paste', 'data-label': pastes[0]! }, 'copy', `Copy ${pastes[0]!}`)]
      : pastes.length === 0
        ? []
        : [
            item({ 'data-action': 'copy-menu', 'aria-haspopup': 'true', 'aria-expanded': String(view.copyMenu) }, 'copy', 'Copy', <span class={`codicon codicon-chevron-${view.copyMenu ? 'down' : 'right'}`} aria-hidden="true"></span>),
            ...(view.copyMenu ? pastes.map((label) => item({ 'data-action': 'row-paste', 'data-label': label }, null, label, null, 'submenu-row')) : []),
          ];
  const opens = [
    ...copy,
    // Open report opens its draft in a file tab of the page; Open in VS Code asks the hub to start VS Code.
    ...commands.map((one) => item(one.file === undefined ? { 'data-action': 'row-command', 'data-label': one.label } : { 'data-action': 'row-report', 'data-file': one.file, title: one.file }, one.icon, one.label)),
    // History, which opens the work item's History tab and shows it, in the header's menu and a row's (operator decision 2026-11-27: History is
    // a tab only on request), for every work item, since the tab shows its state without a ticket's History too; a pool ticket has no work item
    // open, so no tab to show it in.
    ...(row.workItemId === null ? [] : [item({ 'data-action': 'row-history' }, 'history', 'History')]),
    ...(row.url === '' ? [] : [link('ticket', 'Open ticket', 'link-external')]),
    ...(row.links.length > MENU_LINKS ? submenu : row.links.map((one, index) => link(String(index), `Open ${one.label}`, 'link-external'))),
  ];
  const groups = [grouped('main'), grouped('work'), grouped('state'), grouped('notes'), grouped('order'), opens, grouped('asking')].filter((group) => group.length > 0);

  return groups.flatMap((group, index) => (index === 0 ? group : [<Separator />, ...group]));
}

/**
 * The header's row actions (architecture.md § Web page): the row's main control as a button, then the row's menu (`menuRows`) under an
 * ellipsis; nothing when the row offers none. A work item open without a row in the list still has History, so its menu holds that alone.
 */
function Actions({ row, view, workItem }: { row: PageRow | null; view: View; workItem: boolean }) {
  const rows =
    row !== null
      ? menuRows(row, view)
      : workItem
        ? [
            <li role="none">
              <button type="button" class="menu-row" role="menuitem" data-action="open-history">
                <span class="menu-gutter" aria-hidden="true"><span class="codicon codicon-history"></span></span>
                <span class="title">History</span>
              </button>
            </li>,
          ]
        : [];

  if (rows.length === 0) {
    return null;
  }

  const main = row?.actions.find((one) => one.group === 'main');

  return (
    <>
      {main === undefined ? null : (
        <button type="button" class="row-main" data-action="row-action" data-row={rowKey(row!)} data-label={main.label} disabled={waiting(view)} title={offlineTitle(view) ?? main.label}>
          <span class={`codicon codicon-${main.icon}`} aria-hidden="true"></span>
          <span class="row-main-label">{main.label}</span>
        </button>
      )}
      <div class="menu-anchor actions-anchor">
        <button type="button" class="actions" data-action="actions" aria-haspopup="menu" aria-expanded={view.actions} title="Work item actions" aria-label="Work item actions">
          <span class="codicon codicon-ellipsis" aria-hidden="true"></span>
        </button>
        {view.actions ? (
          <ul class="glass menu actions-menu" role="menu" aria-label="Work item actions">
            {rows}
          </ul>
        ) : null}
      </div>
    </>
  );
}

type Entry = NonNullable<PageState['scope']>['conversations'][number];
type SessionRow = NonNullable<Entry['sessions']>[number];

/** A session's provider's mark from the hub's provider descriptors; '' with no provider, or before the hub sent the descriptors. */
const markOf = (provider: string | undefined, state: PageState): string => {
  const providers = state.header?.providers;

  return providers === undefined ? '' : providerMark(provider, providers.find((one) => one.id === provider));
};

/**
 * A session's provider as its mark, the one the New session form shows, in the column after the state codicon on the dropdown's button and every
 * row, so the titles start at one edge; an empty mark of the same width when the provider is unknown.
 */
function ProviderMark({ mark }: { mark: string }) {
  return mark === '' ? <span class="provider" aria-hidden="true"></span> : trusted(mark);
}

/**
 * An earlier session's row under its conversation's in the dropdown: its state codicon, provider's mark, CLI name and age, checked while the page
 * shows it; choosing it opens it read-only. `SessionLabel` draws it, as it draws the dropdown's button while the page shows it.
 */
function SessionRowButton({ entry, one, state, now }: { entry: Entry; one: SessionRow; state: PageState; now: number }) {
  const shown = state.scope?.earlier === true && state.scope.sessionId === one.sessionId;
  const icon = shown ? stateIcon(state.session?.state, state.session?.waitingFor, state.session?.limit) : stateIcon(one.state);

  return (
    <li role="none" key={one.sessionId}>
      <button type="button" class="menu-row conversation-row session-row" role="menuitemradio" aria-checked={shown} data-action="select-session" data-work-item={String(entry.workItemId)} data-session={one.sessionId} title={`${one.title}, started ${ago(one.startedAt, now)}`}>
        <SessionLabel icon={icon} mark={markOf(one.provider, state)} title={one.title} />
        <span class="menu-note">{ago(one.startedAt, now)}</span>
      </button>
    </li>
  );
}

/** A session's state codicon, provider's mark and name, alike on every row of the dropdown and on its button. */
function SessionLabel({ icon, mark, title }: { icon: { icon: string; text: string; tone?: string }; mark: string; title: string }) {
  return (
    <>
      <Codicon {...icon} />
      <ProviderMark mark={mark} />
      <span class="title">{title}</span>
    </>
  );
}

/** Whether the page's session is this entry's: only while it shows the current one, not an earlier one. */
const showsCurrent = (entry: Entry, state: PageState): boolean => entry.workItemId === state.scope?.workItemId && state.scope.earlier !== true;

/** A conversation's state codicon: the page's session's while it shows it, else the entry's. */
const conversationIcon = (entry: Entry, state: PageState) => (showsCurrent(entry, state) ? stateIcon(state.session?.state, state.session?.waitingFor, state.session?.limit) : stateIcon(entry.state));

/** A conversation's provider: the page's session's while it shows it, else the entry's. */
const conversationProvider = (entry: Entry, state: PageState): string | undefined => (showsCurrent(entry, state) ? (state.session?.provider ?? entry.provider) : entry.provider);

/**
 * The dropdown's button: the state codicon, the work item's title over the session's name, muted and left out when it is the title, the
 * provider's mark, and the unread dot while another conversation has unread items.
 */
function PickerLabel({ icon, mark = '', title, session, unread = false }: { icon: VNode; mark?: string; title: string; session?: string | undefined; unread?: boolean }) {
  return (
    <>
      {icon}
      <ProviderMark mark={mark} />
      <span class="picker-text">
        <span class="title">{title}</span>
        {session === undefined || session === title ? null : <span class="picker-session">{session}</span>}
      </span>
      {unread ? <UnreadDot label="Unread replies or state" /> : null}
    </>
  );
}

/**
 * A conversation as each of the dropdown's rows draws it: its current session's state
 * codicon, provider's mark and name as its CLI gives it (`sessionTitle`, the work item's title from a hub that sends none), and the unread dot when
 * `unread` (architecture.md § Unread).
 */
function ConversationLabel({ entry, state, unread = false }: { entry: Entry; state: PageState; unread?: boolean }) {
  return (
    <>
      <SessionLabel icon={conversationIcon(entry, state)} mark={markOf(conversationProvider(entry, state), state)} title={entry.sessionTitle ?? entry.title} />
      {unread ? <UnreadDot label="Unread replies or state" /> : null}
    </>
  );
}


/** The header: the dropdown of the selected work item's conversations, its button drawn as its rows are, and the row's actions. */
export function renderHeader(state: PageState, view: View, now = Date.now()): VNode {
  const scope = state.scope!;
  const earlier = scope.earlier === true ? (selectedEntry(state)?.sessions?.find((one) => one.sessionId === scope.sessionId) ?? null) : null;
  const selected = selectedEntry(state);
  // The button shows the work item's title over the session its row names; its tooltip names both.
  const shownName = earlier?.title ?? selected?.sessionTitle;
  const title = selected?.title ?? scope.title;
  const tooltip = shownName === undefined || shownName === title ? title : `${shownName} · ${title}`;
  // The button carries the dot while a conversation the operator is not looking at has unseen items.
  const othersUnread = scope.conversations.some((entry) => entry.workItemId !== scope.workItemId && entry.unread > 0);
  // New conversation…'s draft shows in the shown work item in place of its current session until its first message starts one.
  const drafting = view.newDraft !== null && view.newDraft.workItemId === scope.workItemId;
  const pickerMenu =
    view.picker ? (
      <ul class="glass menu conversation-menu" role="menu" aria-label="Work items and sessions">
        {scope.conversations.flatMap((entry) => [
          <li role="none" key={entry.workItemId}>
            <button type="button" class="menu-row conversation-row" role="menuitemradio" aria-checked={entry.workItemId === scope.workItemId && scope.earlier !== true && !drafting} data-action="select" data-work-item={String(entry.workItemId)}>
              <ConversationLabel entry={entry} state={state} unread={entry.workItemId !== scope.workItemId && entry.unread > 0} />
            </button>
          </li>,
          // The shown conversation's earlier sessions, newest first, as an approval, a retry or a setup session left them.
          ...(entry.workItemId === scope.workItemId ? (entry.sessions ?? []) : []).map((one) => <SessionRowButton entry={entry} one={one} state={state} now={now} />),
        ])}
        <Separator />
        <li role="none">
          <button type="button" class="menu-row new-row" role="menuitem" data-action="new-conversation">
            <span class="menu-gutter" aria-hidden="true">
              <span class="codicon codicon-add"></span>
            </span>
            <span class="title">New session in this work item…</span>
          </button>
        </li>
      </ul>
    ) : null;
  return (
    <header class="header">
      <button type="button" class="icon back-toggle" data-action="back" title="Back to work items" aria-label="Back to work items">
        <span class="codicon codicon-arrow-left" aria-hidden="true"></span>
      </button>
      <button type="button" class="icon list-toggle" data-action="drawer" title="Work items" aria-label="Work items" aria-controls="list" aria-expanded={view.drawer !== null}>
        <span class="codicon codicon-layout-sidebar-left" aria-hidden="true"></span>
      </button>
      <div class="menu-anchor picker-anchor">
        <button type="button" class="picker" data-action="picker" aria-haspopup="menu" aria-expanded={view.picker} title={drafting ? `New session · ${title}` : tooltip}>
          {drafting ? (
            <PickerLabel icon={<span class="codicon codicon-add state-icon tone-muted" aria-hidden="true"></span>} title={title} session="New session" />
          ) : earlier !== null ? (
            <PickerLabel icon={<Codicon {...stateIcon(state.session?.state, state.session?.waitingFor, state.session?.limit)} />} mark={markOf(state.session?.provider ?? earlier.provider, state)} title={title} session={earlier.title} />
          ) : selected === null ? (
            <PickerLabel icon={<Codicon {...stateIcon(state.session?.state, state.session?.waitingFor, state.session?.limit)} />} title={title} />
          ) : (
            <PickerLabel icon={<Codicon {...conversationIcon(selected, state)} />} mark={markOf(conversationProvider(selected, state), state)} title={title} session={selected.sessionTitle} unread={othersUnread} />
          )}
          <span class="codicon codicon-chevron-down" aria-hidden="true"></span>
        </button>
        {pickerMenu}
      </div>
      <Actions row={selectedRow(state)} view={view} workItem={state.scope?.workItemId != null} />
      <ConnectionDot dot={view.connection} />
    </header>
  );
}

/**
 * A pool ticket's head, while the page shows its ticket in the Browser pane (PRD R125): its title in the dropdown's place, as it has no
 * conversation, and its row's actions.
 */
export function renderPoolHead(row: PageRow, view: View): VNode {
  return (
    <header class="header pool-head">
      <button type="button" class="icon list-toggle" data-action="drawer" title="Work items" aria-label="Work items" aria-controls="list" aria-expanded={view.drawer !== null}>
        <span class="codicon codicon-layout-sidebar-left" aria-hidden="true"></span>
      </button>
      {/* Drawn as the picker a work item's head has, so the head keeps its height. */}
      <button type="button" class="picker opening-title" title={row.title} tabindex={-1} disabled>
        <span class="title">{row.title}</span>
      </button>
      <Actions row={row} view={view} workItem={false} />
      <ConnectionDot dot={view.connection} />
    </header>
  );
}

/**
 * The tab strip atop the column right of the conversation on a wide screen, in `stripTabs`' order (`stripContent`), with the tab of the kind
 * `shown` names (`TabKind.id`) selected; the conversation keeps its own pane beside it. `end`, as the maximize button, closes the strip.
 */
export function renderSideSwitch(shown: string, state: PageState, browser = false, strip: TabStripOptions = { openArtifactPath: null, menu: false, now: 0 }, console = true, end: ComponentChildren = null): VNode {
  return (
    <nav class="tabs side-switch" role="tablist" aria-label="Side panel">
      {stripContent('wide', shown, state, browser, strip, console)}
      {end}
    </nav>
  );
}

/** The column's maximize button, at its strip's end: it covers the whole page with the column, or restores it. */
export function renderMaximize(maximized: boolean): VNode {
  const label = maximized ? 'Restore panel' : 'Maximize panel';

  return (
    <button type="button" class="tab panel-max" data-action="panel-max" title={label} aria-label={label} aria-controls="detail">
      <span class={`codicon codicon-${maximized ? 'screen-normal' : 'screen-full'}`} aria-hidden="true"></span>
    </button>
  );
}

/**
 * The strip over a pool ticket's Browser pane: its link tabs alone (`strip.links`), as it has no conversation, changes, artifacts or session,
 * fitted with More as any strip (`stripContent`).
 */
export function renderPoolTabs(state: PageState, strip: TabStripOptions): VNode {
  return (
    <nav class="tabs" role="tablist">
      {stripContent('wide', 'browser', { ...state, artifacts: [], state: null }, true, strip, false)}
    </nav>
  );
}

/** The conversation's tab strip on a narrower screen: Chat, then the column's tabs in the same order (`stripContent`), with the tab of the kind `shown` names selected. */
export function renderTabs(shown: string, state: PageState, browser = false, strip: TabStripOptions = { openArtifactPath: null, menu: false, now: 0 }, console = true): VNode {
  return (
    <nav class="tabs" role="tablist">
      {stripContent('narrow', shown, state, browser, strip, console)}
    </nav>
  );
}
