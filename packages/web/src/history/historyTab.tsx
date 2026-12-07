// The History kind of tab (architecture.md § Web page, Tabs): open only once asked for (historyFeature.ts), with a close mark.
import { fixedAttr, MenuRow, UnreadDot } from '../tabs/strip.js';
import type { TabCommands } from '../tabs/tabCommands.js';
import type { StripKind, TabKind, TabPane } from '../tabs/tabs.js';

/**
 * The History tab, with a close mark that closes it as an artifact's does; the unread dot on its icon's corner while the state it shows is
 * unread.
 */
function HistoryTab({ selected, unread, attr, pick, closeTab }: { selected: boolean; unread: boolean; attr: string; pick: () => void; closeTab: (focused: boolean) => void }) {
  return (
    <span class={`tab artifact-tab history-tab${selected ? ' selected' : ''}`} role="presentation">
      <button class="tab-open" type="button" role="tab" {...{ [attr]: 'history' }} onClick={pick} aria-selected={selected} tabindex={selected ? 0 : -1} title="History" aria-label={unread ? 'History, unread' : 'History'}>
        <span class="codicon codicon-history" aria-hidden="true"></span>
        {unread ? <UnreadDot /> : null}
        <span class="tab-label">History</span>
      </button>
      <button
        class="tab-close"
        type="button"
        data-action="close-history"
        aria-label="Close History"
        title="Close"
        tabindex={selected ? 0 : -1}
        onClick={(event) => closeTab(event.currentTarget.closest('.history-tab')?.contains(document.activeElement) === true)}
      >
        <span class="codicon codicon-close" aria-hidden="true"></span>
      </button>
    </span>
  );
}

/** What the History tab reads: whether it is open, and whether the state it shows is unread. */
export interface HistoryStripInput {
  open(): boolean;
  unread(): boolean;
}

/**
 * History while open; the unread dot while the state it shows is unread and another tab shows. Its close mark closes the tab, giving the focus
 * to the tab shown next when it had it (`focused`).
 */
export function historyStrip(input: HistoryStripInput, closeTab: (focused: boolean) => void): StripKind {
  return {
    tabs: (context) => {
      if (!input.open()) {
        return [];
      }

      const attr = fixedAttr(context.layout);
      const selected = context.shown === 'history';
      const unread = input.unread() && !selected;

      return [
        {
          id: 'history',
          fit: 2,
          selected,
          unread,
          closable: true,
          subject: '',
          tab: () => HistoryTab({ selected, unread, attr, pick: () => context.pick('history'), closeTab }),
          row: () => <MenuRow attrs={{ [attr]: 'history' }} icon={<span class="codicon codicon-history" />} label="History" unread={unread} onClick={() => context.pick('history')} />,
        },
      ];
    },
  };
}

/**
 * The History kind: its tab while History is open (`open`), its pane, an address that opens it for its work item (`openFor`), and its close
 * mark, which keeps it closed for the work item on this device until History is asked for again (`openFor(null)`).
 */
export function historyKind(strip: HistoryStripInput, pane: TabPane, openFor: (workItemId: number | null) => void, tabs: Pick<TabCommands, 'choose' | 'closeTab'>): TabKind {
  const kind: TabKind = {
    ...historyStrip(strip, (focused) => tabs.closeTab(kind.id, focused)),
    id: 'history',
    shows: () => strip.open(),
    pane,
    open: (route) => {
      if (route.t !== 'history') return false;
      openFor(route.w);
      tabs.choose(kind);
      return true;
    },
    route: () => ({ t: 'history' }),
    show: () => tabs.choose(kind),
    close: () => openFor(null),
    saved: 'clears',
  };

  return kind;
}
