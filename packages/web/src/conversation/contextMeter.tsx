/**
 * The composer's context meter (architecture.md § Context meter), drawn by the web page: a small ring that
 * fills with the share of the session's context in use, toward its auto-compact threshold, with the numbers in its tooltip and a Compact action
 * in its menu.
 */

import { timeAgo, timeAt } from '@switchboard/core/time';
import type { ContextDetails, ContextView, UsageWindow } from '@switchboard/protocol';

/** The details' state in the menu: not asked for, being read, shown, or failed with the reason. */
export type ContextDetailsState = { state: 'none' } | { state: 'loading' } | { state: 'shown'; details: ContextDetails } | { state: 'failed'; error: string };

/** The share of the window, or of the auto-compact threshold, from which the ring turns to the warning colour and the menu advises compacting. */
export const CONTEXT_WARN = 0.8;
/** The share from which the ring turns to the error colour. */
export const CONTEXT_FULL = 0.95;

/** How full the context is, 0 to 1, toward the auto-compact threshold where known, else the window; null with neither. */
export function contextFill(view: ContextView): number | null {
  const limit = view.compactAt ?? view.window;

  return limit === null || limit <= 0 ? null : Math.min(1, Math.max(0, view.used / limit));
}

/** `warn` from `CONTEXT_WARN` and `full` from `CONTEXT_FULL` of the fill; `unknown` without a reading or a window. */
export function contextLevel(view: ContextView | null | undefined): 'unknown' | 'ok' | 'warn' | 'full' {
  const fill = view == null ? null : contextFill(view);

  return fill === null ? 'unknown' : fill >= CONTEXT_FULL ? 'full' : fill >= CONTEXT_WARN ? 'warn' : 'ok';
}

/** A token count as the meter shows it: 950, 12k, 124k, 1.2M, 1M. */
export function tokens(count: number): string {
  if (count < 1_000) {
    return String(Math.round(count));
  }

  if (count < 1_000_000) {
    return `${Math.round(count / 1_000)}k`;
  }

  return `${Number((count / 1_000_000).toFixed(1))}M`;
}

/**
 * The meter's details, one line each: the size against the window, how much is left until auto-compact, and the advice to compact once the
 * context is `warn` full or more; for a size it cannot read, why.
 */
export function contextLines(view: ContextView | null | undefined): string[] {
  if (view == null) {
    return ['Context size unknown: it shows after the session\'s next reply.'];
  }

  if (view.window === null) {
    return [`Context: ${tokens(view.used)} tokens; the context window of ${view.model ?? 'this model'} is unknown.`];
  }

  const lines = [`Context: ${Math.round((view.used / view.window) * 100)}% · ${tokens(view.used)} / ${tokens(view.window)} tokens`];

  if (view.compactAt !== null) {
    const left = Math.max(0, Math.round((1 - view.used / view.compactAt) * 100));

    lines.push(`${left}% left until auto-compact at about ${tokens(view.compactAt)}.`);
  }

  if (contextLevel(view) === 'warn' || contextLevel(view) === 'full') {
    lines.push('Context is nearly full. Run /compact soon.');
  }

  return lines;
}


/** The ring's circumference: a circle of radius 6 in a 16 by 16 box. */
const RING = 2 * Math.PI * 6;

/** The menu's state: closed, open, or open asking to confirm Compact. */
export type ContextMenuState = 'closed' | 'open' | 'confirm';

/** A usage window's name by its length, as Codex's own panel names them: 5-hour, Weekly, else hours or days; with its limit when not the default. */
export function windowName(window: UsageWindow): string {
  const minutes = window.minutes;
  const length =
    minutes === null || minutes <= 0
      ? 'Usage'
      : minutes === 10_080
        ? 'Weekly'
        : minutes % 1_440 === 0
          ? `${minutes / 1_440}-day`
          : minutes % 60 === 0
            ? `${minutes / 60}-hour`
            : `${minutes}-minute`;

  return window.limit === null ? length : `${length} (${window.limit})`;
}

/** A time as the details show it (`timeAt`). */
export function clockTime(at: number, now: number): string {
  return timeAt(at, now);
}

export { timeAgo };

/** What the meter's controls do, given by the composer that draws it. */
export interface ContextMeterActions {
  /** The ring: opens or closes the menu. */
  toggle(): void;
  /** Show details, or Try again after a failure. */
  details(): void;
  /** Compact…, which asks to confirm, Cancel, which goes back, and Compact, which sends `/compact`. */
  compact(): void;
  cancel(): void;
  confirm(): void;
  /** Escape while the menu is open. */
  escape(): void;
}

function Row({ name, value, sub = false }: { name: string; value: string; sub?: boolean }) {
  return (
    <div class={`context-row${sub ? ' sub' : ''}`}>
      <span>{name}</span>
      <span>{value}</span>
    </div>
  );
}

/** The details' rows (architecture.md § Context meter): each row left out when its data is missing. */
function DetailsRows({ details, now }: { details: ContextDetails; now: number }) {
  const parts = details.parts;
  const compacted = details.compacted;
  const how = compacted?.trigger === 'auto' ? 'by itself, ' : compacted?.trigger === 'manual' ? 'on request, ' : '';
  const limit = details.limit;
  // The reset time has a row of its own, since a dated one beside the window's name and share does not fit the menu on one line.
  const windows = (details.windows ?? []).flatMap((window) => [
    <Row name={windowName(window)} value={`${Math.round(window.usedPercent)}%`} />,
    ...(window.resetsAt === null ? [] : [<Row name="Resets" value={clockTime(window.resetsAt, now)} sub />]),
  ]);

  return (
    <div class="context-details">
      {parts === null ? null : (
        <>
          <div class="context-row">Last request</div>
          <Row name="Cache read" value={tokens(parts.cacheRead)} sub />
          {parts.cacheWrite === null ? null : <Row name="Cache write" value={tokens(parts.cacheWrite)} sub />}
          <Row name="Input" value={tokens(parts.input)} sub />
          <Row name="Output" value={tokens(parts.output)} sub />
          {parts.reasoning === null ? null : <Row name="Reasoning, in output" value={tokens(parts.reasoning)} sub />}
        </>
      )}
      {details.model === null ? null : <Row name="Model" value={details.model} />}
      {details.effort === null ? null : <Row name="Effort" value={details.effort} />}
      {compacted === null ? null : <Row name="Last compacted" value={`${how}${timeAgo(compacted.at, now)}`} />}
      <div class="context-heading">Usage limit</div>
      {limit === null ? null : (
        <div class="context-line">
          {`${limit.kind === 'throttle' ? 'Rate limited' : 'Usage limit reached'} · ${limit.resetsAt === null ? 'reset time unknown' : `resets ${clockTime(limit.resetsAt, now)}`}`}
        </div>
      )}
      {windows}
      {windows.length > 0 || limit !== null ? null : details.windows === null ? (
        <div class="context-line">Claude reports plan usage only at a limit; this session is not at one.</div>
      ) : (
        <div class="context-line">Codex sends its plan usage during a turn; none has come since Switchboard started.</div>
      )}
    </div>
  );
}

/**
 * The context meter (architecture.md § Context meter): an icon button with a ring that fills toward the auto-compact threshold, in the
 * description colour, the warning colour from `CONTEXT_WARN` and the error colour from `CONTEXT_FULL`, dashed while the size is unknown; its
 * details are its tooltip and accessible name. A click opens its menu: the details, Show details, which asks the server for `ContextDetails`
 * once, and, for a session the composer can talk to (`compact`), Compact, which asks to confirm before `/compact` is sent. Each control names
 * itself in `data-context`, so the composer can give it the focus.
 */
export function ContextMeter({ view, menu = 'closed', compact = false, details = { state: 'none' }, now = Date.now(), actions }: { view: ContextView | null | undefined; menu?: ContextMenuState; compact?: boolean; details?: ContextDetailsState; now?: number; actions: ContextMeterActions }) {
  const level = contextLevel(view);
  const fill = view == null ? null : contextFill(view);
  const lines = contextLines(view);
  const escape = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && menu !== 'closed') {
      event.stopPropagation();
      actions.escape();
    }
  };
  const button = (
    <button class={`composer-tool context-ring ${level}`} type="button" data-context="toggle" title={lines.join('\n')} aria-label={lines.join(' ')} aria-haspopup="dialog" aria-expanded={menu !== 'closed' ? 'true' : 'false'} onClick={actions.toggle} onKeyDown={escape}>
      <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true" focusable="false">
        <circle class="context-track" cx="8" cy="8" r="6" fill="none" stroke-width="2" />
        {fill === null ? null : <circle class="context-arc" cx="8" cy="8" r="6" fill="none" stroke-width="2" stroke-linecap="round" stroke-dasharray={`${(RING * fill).toFixed(2)} ${RING.toFixed(2)}`} transform="rotate(-90 8 8)" />}
      </svg>
    </button>
  );

  if (menu === 'closed') {
    return button;
  }

  const more =
    details.state === 'none' ? (
      <button class="context-action" type="button" data-context="details" onClick={actions.details}>
        Show details
      </button>
    ) : details.state === 'failed' ? (
      <button class="context-action" type="button" data-context="details" onClick={actions.details}>
        Try again
      </button>
    ) : null;

  return (
    <>
      {button}
      <div class="glass context-menu" role="dialog" aria-label="Context" onKeyDown={escape}>
        {lines.map((line) => (
          <div class="context-line">{line}</div>
        ))}
        {details.state === 'shown' ? (
          <DetailsRows details={details.details} now={now} />
        ) : details.state === 'loading' ? (
          <div class="context-line" role="status">
            Loading details…
          </div>
        ) : details.state === 'failed' ? (
          <div class="context-error" role="alert">
            {details.error}
          </div>
        ) : null}
        {!compact ? (
          more === null ? null : <div class="context-actions">{more}</div>
        ) : menu === 'confirm' ? (
          <>
            <div class="context-confirm">Compact now? The session summarizes the conversation so far and keeps only the summary.</div>
            <div class="context-actions">
              <button class="context-action primary" type="button" data-context="compact-confirm" onClick={actions.confirm}>
                Compact
              </button>
              <button class="context-action" type="button" data-context="cancel" onClick={actions.cancel}>
                Cancel
              </button>
            </div>
          </>
        ) : (
          <div class="context-actions">
            {more}
            <button class="context-action" type="button" data-context="compact" onClick={actions.compact}>
              Compact…
            </button>
          </div>
        )}
      </div>
    </>
  );
}
