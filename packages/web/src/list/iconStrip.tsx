// The unpinned work-item list's vertical status icon strip: one button per non-Done group in fixed order,
// with a lower-right count bubble when non-empty and muted styling when empty.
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

export function StatusIconStrip({ groups, onOpen }: { groups: readonly PageGroup[]; onOpen(key: string): void }): VNode {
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
    </>
  );
}
