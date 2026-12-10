// The left vertical icon strip (always visible outside the phone's layout): one button per non-Done status group
// in fixed order at the top with a lower-right count bubble when non-empty, and Task Manager pinned to the bottom.
import type { PageGroup } from '@volant/shared/routes/listHeaderRoutes';
import type { VNode } from 'preact';

/** The status groups shown in the icon strip, in fixed order, with fallback titles and codicon glyphs. */
export const STRIP_GROUPS = [
  { key: 'blocked', title: 'Blocked on you', glyph: '\u{eaa2}' },
  { key: 'review', title: 'Ready for review', glyph: '\u{ea70}' },
  { key: 'progress', title: 'In progress', glyph: '\u{eba6}' },
  { key: 'unstarted', title: 'Unstarted', glyph: '\u{eb09}' },
  { key: 'snoozed', title: 'Snoozed', glyph: '\u{ec75}' },
] as const;

export type StripBadgeTone = 'error' | 'attention' | 'neutral';

/** The badge tone for a non-empty strip group: error if Blocked on you has a failed row, warning for Blocked on you, neutral otherwise. */
export function stripBadgeTone(key: string, group: PageGroup | undefined): StripBadgeTone {
  if (key === 'blocked') {
    return group?.rows.some((row) => row.stripe === 'error') ? 'error' : 'attention';
  }

  return 'neutral';
}

export interface StatusIconStripProps {
  groups: readonly PageGroup[];
  onOpen(key: string): void;
  taskManagerOpen?: boolean | undefined;
  onToggleTaskManager?: (() => void) | undefined;
}

export function StatusIconStrip({ groups, onOpen, taskManagerOpen = false, onToggleTaskManager }: StatusIconStripProps): VNode {
  return (
    <>
      {STRIP_GROUPS.map((entry) => {
        const group = groups.find((one) => one.key === entry.key);
        const title = group?.title ?? entry.title;
        const glyph = group?.glyph ?? entry.glyph;
        const count = group?.rows.length ?? 0;
        const label = count === 0 ? title : `${title} (${count})`;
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
            <span class="codicon" aria-hidden="true">{glyph}</span>
            {count === 0 ? null : (
              <span class={`icon-strip-badge${tone === 'neutral' ? '' : ` ${tone}`}`} aria-hidden="true">
                {count}
              </span>
            )}
          </button>
        );
      })}
      {onToggleTaskManager === undefined ? null : (
        <div class="icon-strip-bottom">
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
        </div>
      )}
    </>
  );
}
