// The left vertical icon strip (always visible outside the phone's layout): a single Work items button when the sidebar is pinned, or, when
// unpinned, the pinned work items' icons, then one button per non-Done status group in sidebar order with count bubbles,
// and Task Manager / Settings pinned to the bottom.
import type { PageGroup, PageRow, SourceIcon } from '@volant/shared/routes/listHeaderRoutes';
import type { VNode } from 'preact';
import { useRef } from 'preact/hooks';
import { SourceLogo } from './listHeader.js';
import { WorkTile } from './workIcon.js';

/** The status groups shown in the icon strip, in sidebar fallback order, with fallback titles and codicon glyphs. */
export const STRIP_GROUPS = [
  { key: 'review', title: 'Ready for review', glyph: '\u{ea70}' },
  { key: 'blocked', title: 'Blocked on you', glyph: '\u{eaa2}' },
  { key: 'progress', title: 'In progress', glyph: '\u{eba6}' },
  { key: 'unstarted', title: 'Not started', glyph: '\u{eb09}' },
  { key: 'snoozed', title: 'Snoozed', glyph: '\u{ec75}' },
] as const;

export type StripBadgeTone = 'error' | 'attention' | 'review' | 'neutral';

/** The badge tone for a non-empty strip group: error if Blocked on you has a failed row, attention for Blocked on you, review for Ready for review, neutral otherwise. */
export function stripBadgeTone(key: string, group: PageGroup | undefined): StripBadgeTone {
  if (key === 'blocked') {
    return group?.rows.some((row) => row.stripe === 'error') ? 'error' : 'attention';
  }

  if (key === 'review') {
    return 'review';
  }

  return 'neutral';
}

/** A pinned work item's row and the group it is in. */
export interface PinnedEntry {
  readonly row: PageRow;
  readonly group: PageGroup;
}

/** Whether a row is a pinned work item's, which the strip and the Pinned group show. */
export const isPinned = (row: PageRow): boolean => row.pinnedAt !== undefined && row.workItemId !== null;

/**
 * A status group's rows that it lists and counts, in the list and on the strip: all but its pinned work items', which only the Pinned group lists
 * and only their own icons count.
 */
export const unpinnedRows = (group: PageGroup): PageRow[] => group.rows.filter((row) => !isPinned(row));

/** The pinned work items in `groups`, in the order pinned. */
export function pinnedEntries(groups: readonly PageGroup[]): PinnedEntry[] {
  return groups
    .flatMap((group) => group.rows.filter(isPinned).map((row) => ({ row, group })))
    .sort((a, b) => a.row.pinnedAt! - b.row.pinnedAt! || a.row.workItemId! - b.row.workItemId!);
}

/**
 * A pinned work item's badge. While it needs the operator, in Blocked on you or with a question waiting in any group: its waiting questions'
 * count, at least 1, in Blocked on you's tone (error for a failed one). Else in Ready for review, 1 in the review tone; else null.
 */
export function pinnedBadge({ row, group }: PinnedEntry): { count: number; tone: StripBadgeTone } | null {
  const waiting = row.questions ?? 0;

  if (group.key === 'blocked' || waiting > 0) {
    return { count: Math.max(waiting, 1), tone: stripBadgeTone('blocked', { ...group, rows: [row] }) };
  }

  return group.key === 'review' ? { count: 1, tone: 'review' } : null;
}

/** A pinned work item's tooltip: its title, its group and how many questions wait on the operator, when any. */
export function pinnedLabel({ row, group }: PinnedEntry): string {
  const waiting = row.questions ?? 0;

  return `${row.title} · ${group.title}${waiting === 0 ? '' : ` · ${waiting} question${waiting === 1 ? '' : 's'} waiting`}`;
}

/** A badge's classes (list.css). */
export const badgeClass = (tone: StripBadgeTone): string => `icon-strip-badge${tone === 'neutral' ? '' : ` ${tone}`}`;

/** How long a touch holds a pinned icon before it opens Customize, as a right click does. */
const HOLD_MS = 500;

/**
 * A pinned work item's button: its tile, its source's logo on the tile while it has no icon, and its badge; a press opens it, a
 * right click or a held touch opens Customize. `active` while it is open.
 */
function PinnedButton({ entry, active, icons, onOpen, onCustomize }: { entry: PinnedEntry; active: boolean; icons: Readonly<Record<string, SourceIcon>>; onOpen(workItemId: number): void; onCustomize(workItemId: number): void }): VNode {
  const { row, group } = entry;
  const id = row.workItemId!;
  const badge = pinnedBadge(entry);
  const label = pinnedLabel(entry);
  const hold = useRef<{ timer: ReturnType<typeof setTimeout> | null; held: boolean }>({ timer: null, held: false });
  const release = (): void => {
    if (hold.current.timer !== null) clearTimeout(hold.current.timer);
    hold.current.timer = null;
  };

  return (
    <button
      type="button"
      class={`icon-strip-button icon-strip-pinned${active ? ' active' : ''}`}
      data-pinned={String(id)}
      aria-label={label}
      title={label}
      aria-current={active ? 'true' : undefined}
      onClick={() => {
        if (hold.current.held) {
          hold.current.held = false;
          return;
        }

        onOpen(id);
      }}
      onContextMenu={(event) => {
        event.preventDefault();
        release();
        onCustomize(id);
      }}
      onPointerDown={(event) => {
        hold.current.held = false;

        if (event.pointerType === 'touch') {
          release();
          hold.current.timer = setTimeout(() => {
            hold.current = { timer: null, held: true };
            onCustomize(id);
          }, HOLD_MS);
        }
      }}
      onPointerUp={release}
      onPointerCancel={release}
      onPointerLeave={release}
    >
      <WorkTile icon={row.tile?.icon ?? null} color={row.tile?.color ?? null} fallback={<SourceLogo enabled={true} icon={icons[row.sourceKind]} />} class="strip-tile" />
      {badge === null ? null : (
        <span class={badgeClass(badge.tone)} aria-hidden="true">
          {badge.count}
        </span>
      )}
    </button>
  );
}

interface StripEntry {
  readonly key: string;
  readonly title: string;
  readonly glyph: string;
  readonly group: PageGroup | undefined;
}

/** Derives the rendered strip group order from `groups` (excluding `done`), appending any missing fallback entries in fallback order. */
function orderedStripEntries(groups: readonly PageGroup[]): StripEntry[] {
  const entries: StripEntry[] = [];
  const seen = new Set<string>();

  for (const group of groups) {
    if (group.key === 'done' || seen.has(group.key)) {
      continue;
    }

    const fallback = STRIP_GROUPS.find((one) => one.key === group.key);

    seen.add(group.key);
    entries.push({
      key: group.key,
      title: group.title || fallback?.title || group.key,
      glyph: group.glyph || fallback?.glyph || '',
      group,
    });
  }

  for (const fallback of STRIP_GROUPS) {
    if (!seen.has(fallback.key)) {
      seen.add(fallback.key);
      entries.push({ key: fallback.key, title: fallback.title, glyph: fallback.glyph, group: undefined });
    }
  }

  return entries;
}

export interface StatusIconStripProps {
  groups: readonly PageGroup[];
  /** The source kinds' logos (`sourceIcons`), which a pinned work item without an icon shows. */
  icons?: Readonly<Record<string, SourceIcon>> | undefined;
  /** The open work item, whose pinned icon is marked. */
  openWorkItem?: number | null | undefined;
  onOpenPinned?: ((workItemId: number) => void) | undefined;
  onCustomize?: ((workItemId: number) => void) | undefined;
  pinned?: boolean | undefined;
  onOpen(key: string): void;
  onWorkItems?: (() => void) | undefined;
  taskManagerOpen?: boolean | undefined;
  onToggleTaskManager?: (() => void) | undefined;
  settingsOpen?: boolean | undefined;
  onToggleSettings?: (() => void) | undefined;
}

export function StatusIconStrip({ groups, icons = {}, openWorkItem = null, onOpenPinned, onCustomize, pinned = false, onOpen, onWorkItems, taskManagerOpen = false, onToggleTaskManager, settingsOpen = false, onToggleSettings }: StatusIconStripProps): VNode {
  const workItemsActive = !taskManagerOpen && !settingsOpen;
  // The pinned list's Pinned group shows the pinned work items, so the strip draws their icons only while the list is unpinned.
  const pins = onOpenPinned === undefined || pinned ? [] : pinnedEntries(groups);

  return (
    <>
      {/* The app's mark and name, not a control: no hover, no press, a rule below it. */}
      <div class="icon-strip-brand">
        {/* The flat mark in the strip's muted colour, so it does not compete with the pinned work items' tiles below it. */}
        <svg class="icon-strip-mark" viewBox="0 0 64 64" aria-hidden="true">
          <path d="M32 51 C27 34 17 21 3 13 C15 15 25 21 32 33 C39 21 49 15 61 13 C47 21 37 34 32 51 Z" />
        </svg>
        <span class="icon-strip-brand-name">
          Volant
          <br />
          Code
        </span>
      </div>
      {/* The pinned work items, in the order pinned, then a rule. */}
      {pins.length === 0 ? null : (
        <>
          {pins.map((entry) => (
            <PinnedButton key={entry.row.workItemId} entry={entry} active={workItemsActive && entry.row.workItemId === openWorkItem} icons={icons} onOpen={onOpenPinned!} onCustomize={(id) => onCustomize?.(id)} />
          ))}
          <div class="icon-strip-rule" aria-hidden="true"></div>
        </>
      )}
      {pinned ? (
        <button
          type="button"
          class={`icon-strip-button icon-strip-work${workItemsActive ? ' active' : ''}`}
          data-action="icon-strip-work"
          aria-label="Work items"
          title="Work items"
          aria-pressed={workItemsActive}
          onClick={onWorkItems}
        >
          <span class="codicon codicon-vc-work-items" aria-hidden="true"></span>
        </button>
      ) : (
        orderedStripEntries(groups).map((entry) => {
          const group = entry.group === undefined ? undefined : { ...entry.group, rows: unpinnedRows(entry.group) };
          const count = group?.rows.length ?? 0;
          const label = count === 0 ? entry.title : `${entry.title} (${count})`;
          const tone = stripBadgeTone(entry.key, group);

          return (
            <button
              type="button"
              key={entry.key}
              class={`icon-strip-button${count === 0 ? ' empty' : ''}`}
              data-group={entry.key}
              aria-label={label}
              title={label}
              onClick={() => onOpen(entry.key)}
            >
              <span class="codicon" aria-hidden="true">{entry.glyph}</span>
              {count === 0 ? null : (
                <span class={badgeClass(tone)} aria-hidden="true">
                  {count}
                </span>
              )}
            </button>
          );
        })
      )}
      {onToggleTaskManager === undefined && onToggleSettings === undefined ? null : (
        <div class="icon-strip-bottom">
          {onToggleTaskManager === undefined ? null : (
            <button
              type="button"
              class={`icon-strip-button icon-strip-task-manager${taskManagerOpen ? ' active' : ''}`}
              data-action="icon-strip-task-manager"
              aria-label="Task Manager"
              title="Task Manager"
              aria-pressed={taskManagerOpen}
              onClick={onToggleTaskManager}
            >
              <span class="codicon codicon-pulse" aria-hidden="true"></span>
            </button>
          )}
          {onToggleSettings === undefined ? null : (
            <button
              type="button"
              class={`icon-strip-button icon-strip-settings${settingsOpen ? ' active' : ''}`}
              data-action="icon-strip-settings"
              aria-label="Settings"
              title="Settings"
              aria-pressed={settingsOpen}
              onClick={onToggleSettings}
            >
              <span class="codicon codicon-settings-gear" aria-hidden="true"></span>
            </button>
          )}
        </div>
      )}
    </>
  );
}

export type PhoneNavTab = 'work' | 'task-manager' | 'settings';

export interface PhoneNavBarProps {
  active: PhoneNavTab;
  onWorkItems(): void;
  onTaskManager(): void;
  onSettings(): void;
}

/** The sticky bottom navigation bar in the phone layout: Work items, Task Manager, and Settings. */
export function PhoneNavBar({ active, onWorkItems, onTaskManager, onSettings }: PhoneNavBarProps): VNode {
  return (
    <>
      <button
        type="button"
        class={`bottom-bar-button${active === 'work' ? ' active' : ''}`}
        data-action="bottom-bar-work"
        aria-label="Work items"
        title="Work items"
        aria-current={active === 'work' ? 'page' : undefined}
        onClick={onWorkItems}
      >
        <span class="codicon codicon-vc-work-items" aria-hidden="true"></span>
        <span class="bottom-bar-label">Work items</span>
      </button>
      <button
        type="button"
        class={`bottom-bar-button${active === 'task-manager' ? ' active' : ''}`}
        data-action="bottom-bar-task-manager"
        aria-label="Task Manager"
        title="Task Manager"
        aria-current={active === 'task-manager' ? 'page' : undefined}
        onClick={onTaskManager}
      >
        <span class="codicon codicon-pulse" aria-hidden="true"></span>
        <span class="bottom-bar-label">Task Manager</span>
      </button>
      <button
        type="button"
        class={`bottom-bar-button${active === 'settings' ? ' active' : ''}`}
        data-action="bottom-bar-settings"
        aria-label="Settings"
        title="Settings"
        aria-current={active === 'settings' ? 'page' : undefined}
        onClick={onSettings}
      >
        <span class="codicon codicon-settings-gear" aria-hidden="true"></span>
        <span class="bottom-bar-label">Settings</span>
      </button>
    </>
  );
}
