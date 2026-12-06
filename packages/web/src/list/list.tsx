// The page's list of work items (architecture.md § Web page).
import type { ComponentChildren, VNode } from 'preact';
import { MARK_ICONS, SPINNING_MARKS } from '@switchboard/core/group';
import { bandOpen, rowKey } from './listState.js';
import type { PageGroup, PageHeader, PageRow } from '@switchboard/protocol';
import { SourceLogo, themeColor } from './listHeader.js';
import type { SourceIcon } from '@switchboard/core';
import { WindowRows } from './windowRows.js';
import { kept } from '../shell/island.js';
import { handlersContext } from '../shell/handlersContext.js';

/** What the list's rows, headings and pills do, by the row's key (`rowKey`), given by the list feature. */
export interface ListActions {
  /** A work item's row: opens it. */
  open(row: string, workItemId: number): void;
  /** A row's waiting questions: opens its work item at its oldest open card. */
  questions(row: string, workItemId: number): void;
  /** A pool ticket's row: shows its ticket, or opens its menu. */
  poolRow(row: string): void;
  /** A pill with a link: opens it, `external` in a browser tab outside the page. */
  openLink(row: string, which: string, external: boolean): void;
  /** Opens or closes a group, or a band by `<group>:<band>`. */
  group(key: string): void;
  band(key: string): void;
}

export const ListActionsContext = handlersContext<ListActions>('A list control');

/** The codicon Returned's pill shows. */
const RETURNED_GLYPH = '\u{eae2}';
/**
 * A pill on line 2: its icon, a codicon glyph or `logo`, then its text, the full name in its tooltip; a `label`, such as a key's or an issue
 * link's `gh `, before its number is hidden from view, as its icon stands for it, but read with it; where line 2 is narrow the page's CSS
 * hides the text from view only, so it stays the pill's accessible name. `opens` makes a pill with a link open it; without it the pill is a
 * label, a click on it the row's, while the browser pane shows the links.
 */
function Pill({ classes, glyph, logo, label, text, title, opens, style }: { classes: string; glyph?: string; logo?: VNode; label?: string; text: string; title: string; opens?: Opens | undefined; style?: Record<string, string> | undefined }) {
  return (
    <span class={`pill ${classes}`} style={style} title={title} role={opens ? 'link' : undefined} tabIndex={opens ? 0 : undefined} {...opens}>
      {logo ?? (glyph === undefined ? null : <span class="codicon" aria-hidden="true">{glyph}</span>)}
      <span class="pill-text">
        {label === undefined ? null : <span class="key-label">{label}</span>}
        {text}
      </span>
    </span>
  );
}

/** A pill's link: its attributes and its click, which opens the link rather than the row. */
type Opens = { 'data-action': string; 'data-row': string; 'data-link': string; onClick: (event: MouseEvent) => void };

/** The style that gives a pill or link tab icon its link's colour in each theme (list.css, `.link-color`); undefined for none. */
export function linkColor(color: { dark: string; light: string } | null): Record<string, string> | undefined {
  return color === null ? undefined : { '--link-dark': color.dark, '--link-light': color.light };
}

/**
 * A row of the list, drawn in three lines from the server's list row: line 1 the priority dot, the title, the questions waiting and the time; line 2 the
 * comment icon, the playbook with its namespace muted, the ticket key as a pill in its source's colour with
 * its source's logo in place of its source's label, the link pills and Returned; the page's CSS shrinks every pill to its icon where line 2 is narrow and leaves out the link
 * pills and Returned whole, from the last, where they do not fit (list.css, Line 2); line 3 the mark and the
 * details, a muted " · " between them, in their tones. The row's stripe is on its left edge.
 */
function Row({ row, selected, menu, menuPoint, pillsOpen, index, total, icons }: { row: PageRow; selected: boolean; menu: ComponentChildren | null; menuPoint: { x: number; y: number } | undefined; pillsOpen: boolean; index?: number; total?: number; icons: Readonly<Record<string, SourceIcon>> }) {
  const actions = ListActionsContext.use();
  const kind = row.mark?.kind;
  // The questions waiting on the operator: an icon after the title on line 1, where only the title gives up room, so it is never cut or left out;
  // its name and tooltip say how many.
  const waiting = row.workItemId === null ? 0 : (row.questions ?? 0);
  const waitingText = `${waiting} question${waiting === 1 ? '' : 's'} waiting`;
  const mark =
    row.mark === null || kind === undefined ? null : (
      <span class={`codicon codicon-${MARK_ICONS[kind]} mark${SPINNING_MARKS.has(kind) ? ' codicon-modifier-spin' : ''}${kind === 'failed' ? ' failed' : ''}`} role="img" title={row.mark.title} aria-label={row.mark.title}></span>
    );
  const colon = row.playbook.indexOf(':');
  const playbook =
    row.playbook === '' ? null : (
      <span class="playbook" title={row.playbook}>
        {colon === -1 ? null : <span class="namespace">{row.playbook.slice(0, colon + 1)}</span>}
        {row.playbook.slice(colon + 1)}
      </span>
    );
  const classes = ['row', ...(row.stripe === null ? [] : [`stripe-${row.stripe}`]), ...(row.dim ? ['dim'] : []), ...(selected ? ['selected'] : [])].join(' ');
  const key = rowKey(row);
  const hasMenu = row.actions.length + row.opens.length + row.links.length > 0 || row.url !== '' || row.workItemId !== null;
  // Without the browser pane a pill with a link opens it instead of the row's click (PRD R52).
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
  // The key's source logo stands for its label, such as `gh`, which is left in for screen readers.
  const icon = icons[row.sourceKind];
  const number = icon !== undefined && row.ticketNumber !== undefined && row.ticket.endsWith(row.ticketNumber) ? row.ticketNumber : null;
  // The link pills and Returned, each with an icon it shrinks to where line 2 is narrow.
  // A link's name before its badge and a space, such as `gh ` of `gh 18941`, is read with it but hidden from view, as the link's icon stands for it.
  const pills: { classes: string; glyph: string; label?: string; text: string; title: string; opens?: Opens | undefined; style?: Record<string, string> | undefined }[] = [
    ...row.links.map((link, index) => ({ classes: `link ${link.kind}${link.color === null ? '' : ' link-color'}${link.mentioned ? ' mentioned' : ''}`, glyph: link.glyph, style: linkColor(link.color), ...(link.label.endsWith(` ${link.badge}`) ? { label: link.label.slice(0, -link.badge.length) } : {}), text: link.badge, title: `${link.label}${link.mentioned ? ', named in the ticket' : ''}\n${link.url}`, opens: opens(String(index)) })),
    ...(row.returned > 0 ? [{ classes: 'returned', glyph: RETURNED_GLYPH, text: String(row.returned), title: `Returned ${row.returned} ${row.returned === 1 ? 'time' : 'times'}: this ticket's work with this playbook was done before` }] : []),
  ];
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

  return (
    <li class="list-row" data-window-row={index === undefined ? undefined : key} aria-posinset={index === undefined ? undefined : index + 1} aria-setsize={total}>
      <div role="group" aria-label={row.title} aria-description="Press Enter to open" tabIndex={0} class={classes} data-row={key} {...click} title={row.title} onClick={() => (workItemId === null ? actions.poolRow(key) : actions.open(key, workItemId))}>
        <span class="row-head">
          {row.priority === null ? null : <span class="priority" role="img" title={row.priority} aria-label={row.priority}></span>}
          <span class="row-title">{row.title}</span>
          {waiting === 0 ? null : (
            <span class="questions" role="button" tabIndex={-1} aria-label={waitingText} aria-description="Opens the work item at its questions" title={`${waitingText}\nOpens the work item at its questions`} data-action="goto-questions" data-work-item={String(row.workItemId)} onClick={(event) => {
                event.stopPropagation();
                actions.questions(key, row.workItemId!);
              }}>
              <span class="codicon codicon-question" aria-hidden="true"></span>
            </span>
          )}
          {row.time === null ? null : <span class="row-time" title={row.time.title}>{row.time.text}</span>}
        </span>
        <span class="row-line">
          {row.comment === null ? null : <span class="codicon comment" role="img" title={row.comment.title} aria-label="Comments">{row.comment.glyph}</span>}
          {playbook}
          <Pill classes={`ticket${icon?.keyColor === undefined ? '' : ' key-color'}`} style={icon?.keyColor === undefined ? undefined : themeColor('key', icon.keyColor)} logo={<SourceLogo enabled={true} icon={icon} />} {...(number === null ? {} : { label: row.ticket.slice(0, -number.length) })} text={number ?? row.ticket} title={row.url === '' ? row.ticket : `${row.ticket}\n${row.url}`} opens={row.url === '' ? undefined : opens('ticket')} />
          {pills.length === 0 ? null : (
            <span class="row-links">
              {pills.map((pill) => (
                <Pill {...pill} />
              ))}
            </span>
          )}
        </span>
        {mark === null && details.length === 0 ? null : (
          <span class="row-line row-details">
            {mark}
            {details}
          </span>
        )}
      </div>
      {menu === null ? null : (
        <div class="row-menu-anchor" data-x={menuPoint === undefined ? undefined : String(menuPoint.x)} data-y={menuPoint === undefined ? undefined : String(menuPoint.y)}>
          <ul class="glass menu row-menu" role="menu" aria-label={`Actions for ${row.title}`} tabIndex={-1}>{menu}</ul>
        </div>
      )}
    </li>
  );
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
 * The page's list (architecture.md § Web page): the work item groups in their order, each a header with its codicon, title and count that opens or
 * collapses it, then its rows; a collapsed group still shows the selected row, so the selection is never hidden. While a search `filtering` it,
 * only the groups with rows show, every one open, and the search's end says when none matched. `menu` is the row whose menu is
 * open, by its key, with the menu's rows. An open group's rows with a band, Done's, sit under their band's heading, a muted label with its count
 * and a rule that opens or closes it (`bands`, else `OPEN_BANDS`); a closed band still shows the selected row, and a search opens every band.
 `selected` is the work item whose conversation is open, or is opening, or the key of the pool ticket's row the page shows in its place (`rowKey`), and only its row is drawn selected and `aria-current`; keyboard focus,
 * hover and an open row menu never move it, and the focus shows only as the focus ring (list.css).
 * `icons` are the source kinds' declared logos by kind (`sourceIcons`), which key pills show and colour.
 */
export function renderList(groups: readonly PageGroup[], selected: number | string | null, collapsed: ReadonlySet<string>, filtering = false, menu: Menu = null, bands: ReadonlyMap<string, boolean> = new Map(), pillsOpen = false, icons: Readonly<Record<string, SourceIcon>> = {}): VNode | null {
  if (groups.every((group) => group.rows.length === 0)) {
    return filtering ? null : <p class="empty">No work items yet. They appear here when Switchboard starts one.</p>;
  }

  return <WorkList groups={groups} selected={selected} collapsed={collapsed} filtering={filtering} menu={menu} bands={bands} pillsOpen={pillsOpen} icons={icons} />;
}

type Menu = { row: string; rows: ComponentChildren; point?: { x: number; y: number } } | null;

function WorkList({ groups, selected, collapsed, filtering, menu, bands, pillsOpen, icons }: { groups: readonly PageGroup[]; selected: number | string | null; collapsed: ReadonlySet<string>; filtering: boolean; menu: Menu; bands: ReadonlyMap<string, boolean>; pillsOpen: boolean; icons: Readonly<Record<string, SourceIcon>> }) {
  const actions = ListActionsContext.use();

  return (
    <nav class="work-list" aria-label="Work items">
      {groups.map((group) => {
        const open = filtering || !collapsed.has(group.key);
        const isSelected = (row: PageRow): boolean => (typeof selected === 'string' ? rowKey(row) === selected : row.workItemId !== null && row.workItemId === selected);
        const rows = open ? group.rows : group.rows.filter(isSelected);
        const rowList = (shown: readonly PageRow[]) =>
          shown.length === 0 ? null : group.key === 'done' ? (
            <WindowRows rows={shown} selected={typeof selected === 'number' ? selected : null} renderRow={(row, index) => (
              <KeptRow key={rowKey(row)} row={row} selected={isSelected(row)} menu={menu !== null && menu.row === rowKey(row) ? menu.rows : null} menuPoint={menu?.row === rowKey(row) ? menu.point : undefined} pillsOpen={pillsOpen} index={index} total={shown.length} icons={icons} />
            )} />
          ) : (
            <ul class="rows">
              {shown.map((row) => (
                <KeptRow key={rowKey(row)} row={row} selected={isSelected(row)} menu={menu !== null && menu.row === rowKey(row) ? menu.rows : null} menuPoint={menu?.row === rowKey(row) ? menu.point : undefined} pillsOpen={pillsOpen} icons={icons} />
              ))}
            </ul>
          );
        const banded = open && rows.some((row) => row.band !== null);

        return (
          <section class="group" data-group={group.key} key={group.key}>
            <button type="button" class="group-head" data-action="group" data-group={group.key} aria-expanded={open} onClick={() => actions.group(group.key)}>
              <span class={`codicon codicon-chevron-${open ? 'down' : 'right'}`} aria-hidden="true"></span>
              <span class="codicon group-icon" aria-hidden="true">{group.glyph}</span>
              <span class="group-title">{group.title}</span>
              <span class={`group-count${group.rows.length === 0 ? ' zero' : ''}`} aria-label={`${group.rows.length} work items`}>{group.rows.length}</span>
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
            {open && group.rows.length === 0 && group.empty !== null ? <p class="group-empty">{group.empty}</p> : null}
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
