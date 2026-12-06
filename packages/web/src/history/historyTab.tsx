// The History kind of tab (architecture.md § Web page, Tabs): open only once asked for (historyFeature.ts), with a close mark.
import { fixedAttr, MenuRow, UnreadDot } from '../tabs/strip.js';
import type { ScrollPlace } from '../shell/route.js';
import type { StripKind, TabKind } from '../tabs/tabs.js';

/**
 * The History tab, with a close mark that closes it as an artifact's does; the unread dot on its icon's corner while the state it shows is
 * unread.
 */
function HistoryTab({ selected, unread, attr, closeTab }: { selected: boolean; unread: boolean; attr: string; closeTab: (focused: boolean) => void }) {
  return (
    <span class={`tab artifact-tab history-tab${selected ? ' selected' : ''}`} role="presentation">
      <button class="tab-open" type="button" role="tab" {...{ [attr]: 'history' }} aria-selected={selected} tabindex={selected ? 0 : -1} title="History" aria-label={unread ? 'History, unread' : 'History'}>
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
  /** The close mark: closes the tab, giving the focus to the tab shown next when it had it (`focused`). */
  closeTab(focused: boolean): void;
}

/** History while open; the unread dot while the state it shows is unread and another tab shows. */
export function historyStrip(input: HistoryStripInput): StripKind {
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
          tab: () => HistoryTab({ selected, unread, attr, closeTab: input.closeTab }),
          row: () => <MenuRow attrs={{ [attr]: 'history' }} icon={<span class="codicon codicon-history" />} label="History" unread={unread} />,
        },
      ];
    },
  };
}

/** What the History kind does beyond its tab: draws its pane and keeps its place, opens it for a work item, closes it, and chooses its tab. */
export interface HistoryTabInput extends HistoryStripInput {
  draw(host: HTMLElement): void;
  leave(host: HTMLElement): void;
  keep(places: Record<string, ScrollPlace>, workItemId: number, host: HTMLElement): Record<string, ScrollPlace>;
  /** Opens History for the work item an address names, null for none. */
  openFor(workItemId: number | null): void;
  /** Keeps it closed for the work item on this device (`rememberTabs`), until History is asked for again. */
  close(): void;
  choose(): void;
}

export function historyKind(input: HistoryTabInput): TabKind {
  return {
    ...historyStrip(input),
    id: 'history',
    shows: () => input.open(),
    pane: { draw: input.draw, classes: () => ['history-pane'], leave: input.leave, keep: input.keep },
    open: (route) => {
      if (route.t !== 'history') return false;
      input.openFor(route.w);
      input.choose();
      return true;
    },
    route: () => ({ t: 'history' }),
    show: () => input.choose(),
    close: () => input.close(),
    saved: 'clears',
  };
}
