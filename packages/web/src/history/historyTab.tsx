// The History kind of tab (architecture.md § Web page, Tabs): open only once asked for (main.ts `openHistory`), with a close mark, and the tab
// every work item opens on while the operator last chose it.
import { fixedAttr, MenuRow, UnreadDot } from '../tabs/strip.js';
import type { ScrollPlace } from '../shell/route.js';
import type { StripKind, TabKind } from '../tabs/tabs.js';

/**
 * The History tab, with a close mark that closes it as an artifact's does; the unread dot on its icon's corner while the state it shows is
 * unread.
 */
function HistoryTab({ selected, unread, attr }: { selected: boolean; unread: boolean; attr: string }) {
  return (
    <span class={`tab artifact-tab history-tab${selected ? ' selected' : ''}`} role="presentation">
      <button class="tab-open" type="button" role="tab" {...{ [attr]: 'history' }} aria-selected={selected} tabindex={selected ? 0 : -1} title="History" aria-label={unread ? 'History, unread' : 'History'}>
        <span class="codicon codicon-history" aria-hidden="true"></span>
        {unread ? <UnreadDot /> : null}
        <span class="tab-label">History</span>
      </button>
      <button class="tab-close" type="button" data-action="close-history" aria-label="Close History" title="Close" tabindex={selected ? 0 : -1}>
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
          tab: () => HistoryTab({ selected, unread, attr }),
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
    // An address from before History took the Status tab's place names `status`.
    legacy: { status: 'history' },
    // An address from before History was a tab kept it as `h`, which opens the tab.
    open: (route) => {
      if (route.t !== 'history' && !(route.t === null && route.h != null)) return false;
      input.openFor(route.w);
      input.choose();
      return true;
    },
    route: () => ({ t: 'history' }),
    show: () => input.choose(),
    close: () => input.close(),
    saved: { openOn: 'history' },
  };
}
