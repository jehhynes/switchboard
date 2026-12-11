// The page's list of work items.
import type { ComponentChildren, VNode } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { MARK_ICONS, SPINNING_MARKS } from '@volant/shared/list/marks';
import { bandOpen, rowKey, titleTooltip } from './listState.js';
import type { PageGroup, PageHeader, PageRow, SourceIcon } from '@volant/shared/routes/listHeaderRoutes';
import type { ProviderDescriptor } from '@volant/shared/routes/newSessionRoutes';
import { SourceLogo } from './listHeader.js';
import { ProviderMark } from '../shell/providerIcons.js';
import { WindowRows } from './windowRows.js';
import { WorkTile } from './workIcon.js';
import { pinnedEntries, pinnedNeedsYou, unpinnedRows } from './iconStrip.js';
import { kept } from '../shell/island.js';
import { handlersContext } from '../shell/handlersContext.js';
import { Menu, placeInView } from '../shell/menu.js';
import { hasRowMenu, RowMenu, rowMenuState } from '../conversation/header.js';
import type { RowMenuState } from '../conversation/header.js';

/** What the list's rows, headings and pills do, by the row's key (`rowKey`), given by the list feature. */
export interface ListActions {
  /** A work item's row: opens it. */
  open(row: string, workItemId: number): void;
  /** A row's waiting questions: opens its work item at its oldest open card. */
  questions(row: string, workItemId: number): void;
  /** A pool ticket's row: shows its ticket; false where the page shows none, so the row opens its menu. */
  poolRow(row: string): boolean;
  /** A row's menu opened: the list's keyboard place moves to its row, as F8 starts from it. */
  menu(row: string): void;
  /** A pill with a link: opens it, `external` in a browser tab outside the page. */
  openLink(row: string, which: string, external: boolean): void;
  /** Opens or closes a group, or a band by `<group>:<band>`. */
  group(key: string): void;
  band(key: string): void;
}

export const ListActionsContext = handlersContext<ListActions>('A list control');

/** The codicon Returned shows. */
const RETURNED_GLYPH = '\u{eae2}';
/**
 * A borderless inline link on line 2: its icon (a codicon glyph or `logo`), and when item numbers are shown its text, with the full name in
 * its tooltip; a `label` (such as `gh `) before its number is hidden from view but read with it. When `text` is omitted, `ariaLabel` names it
 * for screen readers. `opens` makes the link clickable; without it, clicks go to the row.
 */
function RowLink({ classes, glyph, logo, label, text, ariaLabel, title, opens, style }: { classes: string; glyph?: string | undefined; logo?: VNode | undefined; label?: string | undefined; text?: string | undefined; ariaLabel?: string | undefined; title: string; opens?: Opens | undefined; style?: Record<string, string> | undefined }) {
  return (
    <span class={`row-link ${classes}`} style={style} title={title} aria-label={ariaLabel} role={opens ? 'link' : undefined} tabIndex={opens ? 0 : undefined} {...opens}>
      {logo ?? (glyph === undefined ? null : <span class="codicon" aria-hidden="true">{glyph}</span>)}
      {text === undefined ? null : (
        <span class="row-link-text">
          {label === undefined ? null : <span class="key-label">{label}</span>}
          {text}
        </span>
      )}
    </span>
  );
}

/** A link's attributes and click handler, which opens the link rather than the row. */
type Opens = { 'data-action': string; 'data-row': string; 'data-link': string; onClick: (event: MouseEvent) => void };

/** The style that gives a row link or link tab icon its link's colour in each theme (list.css, `.link-color`); undefined for none. */
export function linkColor(color: { dark: string; light: string } | null): Record<string, string> | undefined {
  return color === null ? undefined : { '--link-dark': color.dark, '--link-light': color.light };
}


/**
 * A row of the list, drawn in three lines from the server's list row: line 1 the primary ticket's source logo (with the priority dot on its
 * top-right corner), the title, the questions waiting and the time; line 2, left out when empty, the repository unless it is the primary one,
 * the ticket's reference in its source, the playbook unless a stand-in (without its namespace prefix, full name in tooltip), secondary links
 * (icon-only by default, with numbers when shown), then the comment icon and Returned right-aligned at the end; line 3 the mark and the details, a muted " · " between them, in their tones, then the latest session's
 * provider's mark right-aligned (`providers`, the list header's), muted once that session has ended or failed. The row's stripe is on its left edge.
 * A work item's icon tile sits before its title; in the Pinned group, the needs-you dot (`dot`) sits before the time.
 */
function Row({ row, selected, menuState, closeOn, pillsOpen, index, total, icons, showItemNumbers, providers, dot = false }: { row: PageRow; selected: boolean; menuState: RowMenuState; closeOn: string; pillsOpen: boolean; index?: number; total?: number; icons: Readonly<Record<string, SourceIcon>>; showItemNumbers: boolean; providers: readonly ProviderDescriptor[]; dot?: boolean | undefined }) {
  const actions = ListActionsContext.use();
  const kind = row.mark?.kind;
  // Whether questions wait on the operator: a mark after the title on line 1, where only the title gives up room, so it is never cut or left out;
  // it says that questions wait, not how many.
  const waiting = row.workItemId !== null && (row.questions ?? 0) > 0;
  const mark =
    row.mark === null || kind === undefined ? null : (
      <span
        class={`codicon codicon-${row.mark.icon ?? MARK_ICONS[kind]} mark${row.mark.icon === undefined && SPINNING_MARKS.has(kind) ? ' codicon-modifier-spin' : ''}${kind === 'failed' || row.mark.tone === 'error' ? ' failed' : row.mark.tone === 'attention' ? ' attention' : row.mark.tone === 'muted' ? ' muted' : ''}`}
        role="img"
        title={row.mark.title}
        aria-label={row.mark.title}
      ></span>
    );
  const colon = row.playbook.indexOf(':');
  // A stand-in, such as `ad-hoc` or a running triage, is left off the row; search and History still name it.
  const playbook =
    row.playbook === '' || row.standIn === true ? null : (
      <span class="playbook" title={row.playbook}>
        {colon === -1 ? row.playbook : row.playbook.slice(colon + 1)}
      </span>
    );
  const classes = ['row', ...(row.stripe === null ? [] : [`stripe-${row.stripe}`]), ...(row.dim ? ['dim'] : []), ...(selected ? ['selected'] : [])].join(' ');
  const key = rowKey(row);
  // Where a right click opened the row's menu, from the row's corner; undefined for under the row's start.
  const [point, setPoint] = useState<{ x: number; y: number } | undefined>(undefined);
  // Without the browser pane a link opens it instead of the row's click.
  const opens = (which: string): Opens | undefined =>
    pillsOpen
      ? {
          'data-action': 'open-link',
          'data-row': key,
          'data-link': which,
          onClick: (event) => {
            event.preventDefault();
            event.stopPropagation();
            actions.openLink(key, which, event.ctrlKey || event.metaKey);
          },
        }
      : undefined;
  const icon = icons[row.sourceKind];
  const ticketTitle = row.url === '' ? row.ticket : `${row.ticket}\n${row.url}`;
  const ticketOpens = row.url === '' ? undefined : opens('ticket');
  // Line 1's source logo opens the ticket too; it is the ticket's Tab stop only where line 2 shows no reference.
  const logoLink = ticketOpens !== undefined && row.ref === undefined;
  // Line 2's repository, never the primary one: it gives way first, down to its icon and a few letters, with its whole name in the tooltip.
  const repo =
    row.repo === undefined ? null : (
      <span class="row-repo" title={row.repo.title}>
        <span class="codicon codicon-repo" aria-hidden="true"></span>
        <span class="row-repo-name">{row.repo.text}</span>
      </span>
    );
  // The ticket's reference in its source, such as `#18941`, which never shrinks and opens the ticket; its name adds the ticket's key, which names
  // the source, so two sources' `#7` differ.
  const ref = row.ref === undefined ? null : <RowLink classes="ticket ref" text={row.ref} ariaLabel={row.ticket === row.ref ? row.ref : `${row.ref}, ${row.ticket}`} title={ticketTitle} opens={ticketOpens} />;
  // Line 2's links, each with its number when `numbered`, or icon-only for the numbered links' `copy`.
  const lineLinks = (numbered: boolean, copy: boolean): VNode[] =>
    row.links.map((link, linkIndex) => {
      const linkLogo = link.icon === undefined ? undefined : <SourceLogo enabled={true} icon={link.icon} />;
      const linkLabel = link.label.endsWith(` ${link.badge}`) ? link.label.slice(0, -link.badge.length) : undefined;
      const shown = numbered && !copy;

      return (
        <RowLink
          classes={`link ${link.kind}${link.color === null ? '' : ' link-color'}${link.mentioned ? ' mentioned' : ''}`}
          logo={linkLogo}
          glyph={linkLogo === undefined ? link.glyph : undefined}
          style={linkColor(link.color)}
          label={shown ? linkLabel : undefined}
          text={shown ? link.badge : undefined}
          ariaLabel={shown ? undefined : link.label}
          title={`${link.label}${link.mentioned ? ', named in the ticket' : ''}\n${link.url}`}
          opens={opens(String(linkIndex))}
        />
      );
    });
  // With numbers shown, the numbered links sit in a one-line box and wrap out of view when they do not fit, which brings their icon-only copy,
  // placed one line above them, into view (list.css), and only the links in view are Tab stops (fitListLinks in listFeature.ts); without numbers,
  // the icons alone, each dropping out whole when it does not fit.
  const linkCount = row.links.length;
  const links =
    linkCount === 0 ? null : showItemNumbers ? (
      <span class="row-links numbered" style={{ '--icons': String(linkCount) }}>
        <span class="row-links-full">
          {lineLinks(true, false)}
          <span class="row-links-compact" aria-hidden="true">
            {lineLinks(true, true)}
          </span>
        </span>
      </span>
    ) : (
      <span class="row-links">{lineLinks(false, false)}</span>
    );
  const returned =
    row.returned > 0 ? (
      <span
        class="returned"
        role="img"
        title={`Rework: ${row.returned} earlier ${row.returned === 1 ? 'work item' : 'work items'} for this ticket started a session using this playbook or a playbook listed in Rework of`}
        aria-label={`Rework: ${row.returned} earlier ${row.returned === 1 ? 'work item' : 'work items'}`}
      >
        <span class="codicon" aria-hidden="true">{RETURNED_GLYPH}</span>
        {row.returned > 1 ? <span class="returned-count">{row.returned}</span> : null}
      </span>
    ) : null;
  const comment = row.comment === null ? null : <span class="codicon comment" role="img" title={row.comment.title} aria-label="Comments">{row.comment.glyph}</span>;
  // The comment and Returned end the line, so the repository starts every line 2 at the same place.
  const end =
    comment === null && returned === null ? null : (
      <span class="row-line-end">
        {comment}
        {returned}
      </span>
    );
  const hasLine2 = repo !== null || ref !== null || playbook !== null || links !== null || end !== null;
  const details = row.details.map((detail, index) => [
    index > 0 ? <span class="row-detail-separator" aria-hidden="true">·</span> : null,
    <span class={`row-detail${detail.tone === null ? '' : ` ${detail.tone}`}`} title={detail.title ?? undefined}>{detail.text}</span>,
  ]);
  // A pool ticket has no conversation to open, so its click shows its ticket in the Browser pane, or without one opens its menu under it (listFeature.ts).
  const workItemId = row.workItemId;
  const click: Record<string, string> =
    workItemId === null
      ? { 'data-action': 'pool-menu', 'data-row': key, ...(selected ? { 'aria-current': 'true' } : {}) }
      : { 'data-action': 'select', 'data-work-item': String(workItemId), 'aria-current': String(selected) };

  const attrs: Record<string, string> = index === undefined ? {} : { 'data-window-row': key, 'aria-posinset': String(index + 1), 'aria-setsize': String(total) };
  const plain = (event: KeyboardEvent): boolean => !event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey;

  // The row and its menu, which a right click, the Menu key or Shift+F10 opens, and a pool ticket's click where it shows no ticket. Any click in the
  // row, a pill's too, closes it.
  return (
    <Menu
      as="li"
      class="list-row"
      attrs={attrs}
      place={placeAtRow}
      closeOn={closeOn}
      button={(open, toggle) => {
        /** Opens the row's menu, at `at` in the row for a right click; a row with nothing to offer opens none. */
        const openMenu = (event: Event, at?: { x: number; y: number }): void => {
          if (!hasRowMenu(row)) return;
          setPoint(at);
          toggle(event, true);
          actions.menu(key);
        };

        return (
          <div
            role="group"
            aria-label={row.title}
            aria-description="Press Enter to open"
            tabIndex={0}
            class={classes}
            data-row={key}
            {...click}
            title={titleTooltip(row)}
            onClickCapture={(event) => {
              if (open) toggle(event, false);
            }}
            onClick={(event) => {
              if (workItemId !== null) actions.open(key, workItemId);
              else if (!actions.poolRow(key) && !open) openMenu(event);
            }}
            onContextMenu={(event) => {
              event.preventDefault();
              // Windows can follow the Menu key's keydown with contextmenu after the menu has opened.
              if (open && event.button !== 2) return;
              const box = event.currentTarget.parentElement!.getBoundingClientRect();
              openMenu(event, { x: event.clientX - box.left, y: event.clientY - box.top });
            }}
            onKeyDown={(event) => {
              if (event.defaultPrevented || event.target !== event.currentTarget) return;
              if ((plain(event) && event.key === 'ContextMenu') || (event.shiftKey && !event.ctrlKey && !event.metaKey && !event.altKey && event.key === 'F10')) {
                event.preventDefault();
                openMenu(event);
              }
            }}
          >
            <span class="row-head">
              <span
                class={`row-source${ticketOpens !== undefined && !logoLink ? ' clickable' : ''}`}
                title={ticketTitle}
                aria-label={logoLink ? row.ticket : undefined}
                role={logoLink ? 'link' : undefined}
                tabIndex={logoLink ? 0 : undefined}
                {...(logoLink ? ticketOpens : ticketOpens === undefined ? undefined : { onClick: ticketOpens.onClick })}
              >
                {/* A chosen icon takes the source logo's place, and its link to the ticket. */}
                {row.tile?.icon == null ? <SourceLogo enabled={true} icon={icon} /> : <WorkTile icon={row.tile.icon} color={row.tile.color} class="row-tile" />}
                {row.priority === null ? null : <span class="priority" role="img" title={row.priority} aria-label={row.priority}></span>}
              </span>
              <span class="row-title">{row.title}</span>
              {!waiting ? null : (
                <span class="questions needs-you" role="button" tabIndex={-1} aria-label="Questions waiting" aria-description="Opens the work item at its questions" title={'Questions waiting\nOpens the work item at its questions'} data-action="goto-questions" data-work-item={String(row.workItemId)} onClick={(event) => {
                    event.stopPropagation();
                    actions.questions(key, row.workItemId!);
                  }}>
                  <span aria-hidden="true">?</span>
                </span>
              )}
              {dot ? <span class="needs-you needs-you-dot" aria-hidden="true"></span> : null}
              {row.time === null ? null : <span class="row-time" title={row.time.title}>{row.time.text}</span>}
            </span>
            {!hasLine2 ? null : (
              <span class="row-line">
                {repo}
                {ref}
                {playbook}
                {links}
                {end}
              </span>
            )}
            {mark === null && details.length === 0 && row.provider === undefined ? null : (
              <span class="row-line row-details">
                {mark}
                {details.length === 0 ? null : <span class="row-detail-list">{details}</span>}
                <ProviderMark provider={row.provider?.id} mark={providers.find((one) => one.id === row.provider?.id)} class={`provider row-provider${row.provider?.live === false ? ' idle' : ''}`} />
              </span>
            )}
          </div>
        );
      }}
    >
      {(close) => <OpenRowMenu row={row} point={point} menuState={menuState} close={close} />}
    </Menu>
  );
}

/**
 * A row's open menu (`RowMenu`), fixed to the viewport at its row (`placeRowMenu`). It takes the focus as it opens, with no row chosen, so Enter
 * alone runs nothing and Down or Up chooses the first or last row.
 */
function OpenRowMenu({ row, point, menuState, close }: { row: PageRow; point: { x: number; y: number } | undefined; menuState: RowMenuState; close: () => void }) {
  const anchor = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => anchor.current?.querySelector<HTMLElement>('.row-menu')?.focus(), [point]);

  return (
    <div ref={anchor} class="row-menu-anchor" data-x={point === undefined ? undefined : String(point.x)} data-y={point === undefined ? undefined : String(point.y)} onContextMenu={(event) => event.preventDefault()}>
      <RowMenu row={row} menuState={menuState} close={close} class="glass menu row-menu" label={`Actions for ${row.title}`} focusable />
    </div>
  );
}

/**
 * Places a row's open menu at its row in the viewport: where the right click was, kept as its offset from the row, or under the row's start;
 * the row's place is read again on each placing, so the menu stays with it. Kept inside the viewport.
 */
function placeRowMenu(anchor: HTMLElement): void {
  const width = document.documentElement.clientWidth;
  const height = document.documentElement.clientHeight;
  const box = anchor.parentElement!.getBoundingClientRect();
  const x = box.left + (anchor.dataset['x'] === undefined ? 8 : Number(anchor.dataset['x']));
  const y = box.top + (anchor.dataset['y'] === undefined ? box.height - 4 : Number(anchor.dataset['y']));

  anchor.style.left = `${Math.round(width === 0 ? x : Math.min(Math.max(0, x), width))}px`;
  anchor.style.top = `${Math.round(height === 0 ? y : Math.min(Math.max(0, y), height))}px`;
}

/** A row menu's place: at its row (`placeRowMenu`), then turned and sized to fit the viewport (`placeInView`). */
export function placeAtRow(entry: HTMLElement): void {
  const anchor = entry.querySelector<HTMLElement>(':scope > .row-menu-anchor');

  if (anchor !== null) placeRowMenu(anchor);
  placeInView(entry);
}

/** The Pinned group, which heads the list: the pinned work items in `groups`, in the order pinned; null with none. */
export function pinnedGroup(groups: readonly PageGroup[]): PageGroup | null {
  const rows = pinnedEntries(groups).map((entry) => entry.row);

  return rows.length === 0 ? null : { key: 'pinned', title: 'Pinned', glyph: '\u{eba0}', empty: null, rows };
}

/** A row drawn again only when its row or its place in the list changed (`kept`). */
const KeptRow = kept(Row);
const NO_ICONS: Readonly<Record<string, SourceIcon>> = {};
const iconsOf = new WeakMap<PageHeader, Record<string, SourceIcon>>();

/** The source kinds' declared logos by kind, from the list header's source groups; the same object for the same header, so rows are not drawn again. */
export function sourceIcons(header: PageHeader | null): Readonly<Record<string, SourceIcon>> {
  if (header === null) {
    return NO_ICONS;
  }

  let icons = iconsOf.get(header);

  if (icons === undefined) {
    icons = Object.fromEntries((header.sources ?? []).flatMap((group) => (group.icon === undefined ? [] : [[group.kind, group.icon]])));
    iconsOf.set(header, icons);
  }

  return icons;
}

/** A group's rows in runs of one band each, in their order; a row without a band is in a run with no heading. */
export function bandRuns(rows: readonly PageRow[]): Array<{ band: string | null; rows: PageRow[] }> {
  const runs: Array<{ band: string | null; rows: PageRow[] }> = [];

  for (const row of rows) {
    const band = row.band;
    const last = runs.at(-1);

    if (last !== undefined && last.band === band) {
      last.rows.push(row);
    } else {
      runs.push({ band, rows: [row] });
    }
  }

  return runs;
}

/**
 * The page's list: the work item groups in their order, each a header with its codicon, title and count that opens or
 * collapses it, then its rows; a collapsed group still shows the selected row, so the selection is never hidden. While a search `filtering` it,
 * only the groups with rows show, every one open, and the search's end says when none matched. `menuState` is what the rows'
 * menus read of the page (`rowMenuState`). An open group's rows with a band, Done's, sit under their band's heading, a muted label with its count
 * and a rule that opens or closes it (`bands`, else `OPEN_BANDS`); a closed band still shows the selected row, and a search opens every band.
 `selected` is the work item whose conversation is open, or is opening, or the key of the pool ticket's row the page shows in its place (`rowKey`), and only its row is drawn selected and `aria-current`; keyboard focus,
 * hover and an open row menu never move it, and the focus shows only as the focus ring (list.css).
 * `icons` are the source kinds' declared logos by kind (`sourceIcons`), which key pills show and colour. A row's menu closes when its
 * `closeOn(rowKey)` changes. `providers` are the registered providers, whose marks end the rows' line 3.
 */
export function renderList(groups: readonly PageGroup[], selected: number | string | null, collapsed: ReadonlySet<string>, filtering = false, menuState: RowMenuState = rowMenuState(false, null), bands: ReadonlyMap<string, boolean> = new Map(), pillsOpen = false, icons: Readonly<Record<string, SourceIcon>> = {}, closeOn: (row: string) => string = () => '', showItemNumbers = false, providers: readonly ProviderDescriptor[] = []): VNode | null {
  if (groups.every((group) => group.rows.length === 0)) {
    return filtering ? null : <p class="empty">No work items yet. They appear here when Volant Code starts one.</p>;
  }

  return <WorkList groups={groups} selected={selected} collapsed={collapsed} filtering={filtering} menuState={menuState} bands={bands} pillsOpen={pillsOpen} icons={icons} closeOn={closeOn} showItemNumbers={showItemNumbers} providers={providers} />;
}

function WorkList({ groups, selected, collapsed, filtering, menuState, bands, pillsOpen, icons, closeOn, showItemNumbers, providers }: { groups: readonly PageGroup[]; selected: number | string | null; collapsed: ReadonlySet<string>; filtering: boolean; menuState: RowMenuState; bands: ReadonlyMap<string, boolean>; pillsOpen: boolean; icons: Readonly<Record<string, SourceIcon>>; closeOn: (row: string) => string; showItemNumbers: boolean; providers: readonly ProviderDescriptor[] }) {
  const actions = ListActionsContext.use();
  // The Pinned group's rows that need the operator, from the groups they are in, with no question mark to say so: Blocked on you's, which get the dot.
  const dots = new Set(pinnedEntries(groups.filter((group) => group.key !== 'pinned')).filter((entry) => pinnedNeedsYou(entry) && !((entry.row.questions ?? 0) > 0)).map((entry) => rowKey(entry.row)));
  const pinnedListed = groups.some((group) => group.key === 'pinned');

  return (
    <nav class="work-list" aria-label="Work items">
      {groups.map((group) => {
        const open = filtering || !collapsed.has(group.key);
        const isSelected = (row: PageRow): boolean => (typeof selected === 'string' ? rowKey(row) === selected : row.workItemId !== null && row.workItemId === selected);
        // A pinned work item's row shows only in the Pinned group, and only it counts the row.
        const listed = pinnedListed && group.key !== 'pinned' ? unpinnedRows(group) : group.rows;
        const count = listed.length;
        // A search leaves out a group with no rows that match, as one whose matches are all pinned.
        if (filtering && count === 0) return null;
        const rows = open ? listed : listed.filter(isSelected);
        const rowList = (shown: readonly PageRow[]) =>
          shown.length === 0 ? null : group.key === 'done' ? (
            <WindowRows rows={shown} selected={typeof selected === 'number' ? selected : null} renderRow={(row, index) => (
              <KeptRow key={rowKey(row)} row={row} selected={isSelected(row)} menuState={menuState} closeOn={closeOn(rowKey(row))} pillsOpen={pillsOpen} index={index} total={shown.length} icons={icons} showItemNumbers={showItemNumbers} providers={providers} />
            )} />
          ) : (
            <ul class="rows">
              {shown.map((row) => (
                <KeptRow key={rowKey(row)} row={row} selected={isSelected(row)} menuState={menuState} closeOn={closeOn(rowKey(row))} pillsOpen={pillsOpen} icons={icons} showItemNumbers={showItemNumbers} providers={providers} dot={group.key === 'pinned' && dots.has(rowKey(row))} />
              ))}
            </ul>
          );
        // The Pinned group keeps the order pinned, without the bands of the groups its rows come from.
        const banded = open && group.key !== 'pinned' && rows.some((row) => row.band !== null);

        return (
          <section class="group" data-group={group.key} key={group.key}>
            <button type="button" class="group-head" data-action="group" data-group={group.key} aria-expanded={open} onClick={() => actions.group(group.key)}>
              <span class={`codicon codicon-chevron-${open ? 'down' : 'right'}`} aria-hidden="true"></span>
              <span class="codicon group-icon" aria-hidden="true">{group.glyph}</span>
              <span class="group-title">{group.title}</span>
              <span class={`group-count${count === 0 ? ' zero' : ''}`} aria-label={`${count} work items`}>{count}</span>
            </button>
            {!banded
              ? rowList(rows)
              : bandRuns(rows).map((run) => {
                  if (run.band === null) {
                    return rowList(run.rows);
                  }

                  const key = `${group.key}:${run.band}`;
                  const shown = filtering || bandOpen(key, bands);

                  return (
                    <div class="band" key={key}>
                      <button type="button" class="band-head" data-action="band" data-band={key} aria-expanded={shown} onClick={() => actions.band(key)}>
                        <span class={`codicon codicon-chevron-${shown ? 'down' : 'right'}`} aria-hidden="true"></span>
                        <span class="band-title">{run.band}</span>
                        <span class="band-count" aria-label={`${run.rows.length} work items`}>
                          {run.rows.length}
                        </span>
                        <span class="band-rule" aria-hidden="true"></span>
                      </button>
                      {rowList(shown ? run.rows : run.rows.filter(isSelected))}
                    </div>
                  );
                })}
            {open && count === 0 && group.empty !== null ? <p class="group-empty">{group.empty}</p> : null}
          </section>
        );
      })}
    </nav>
  );
}

/** What the list's host shows: the list and the search's end. */
export function renderListPane(list: VNode | null, end: ComponentChildren): VNode {
  return (
    <>
      {list}
      {end}
    </>
  );
}
