// A work item being opened (architecture.md § Web page, Opening a work item): its own head and a placeholder at once, then its conversation, or
// why it could not be opened in its place. The work item shown before never shows under another one's title.
import type { VNode } from 'preact';
import { ConnectionDot } from '../connection/connectionView.js';
import type { DotView } from '../connection/connectionView.js';
import { HeaderActionsContext } from '../conversation/header.js';

/** The work item being opened, and why it could not be, or null while it opens. */
export interface Opening {
  workItemId: number;
  title: string;
  error: string | null;
}

export function renderOpeningHead(opening: Opening, dot: DotView | null | undefined): VNode {
  return <OpeningHead opening={opening} dot={dot} />;
}

function OpeningHead({ opening, dot }: { opening: Opening; dot: DotView | null | undefined }) {
  const actions = HeaderActionsContext.use();

  return (
    <header class="header opening-head">
      <button type="button" class="icon back-toggle" data-action="back" onClick={actions.back} title="Back to work items" aria-label="Back to work items">
        <span class="codicon codicon-arrow-left" aria-hidden="true"></span>
      </button>
      <button type="button" class="icon list-toggle" data-action="drawer" onClick={actions.drawer} title="Work items" aria-label="Work items" aria-controls="list">
        <span class="codicon codicon-layout-sidebar-left" aria-hidden="true"></span>
      </button>
      {/* Drawn as the picker the work item's own head has, so the head keeps its height. */}
      <button type="button" class="picker opening-title" title={opening.title} tabindex={-1} disabled>
        <span class="title">{opening.title}</span>
      </button>
      <ConnectionDot dot={dot} />
    </header>
  );
}

/** What a failed open offers: to try again, or to go back to the list. */
export interface OpeningActions {
  retry(): void;
  back(): void;
}

export function renderOpening(opening: Opening, actions: OpeningActions): VNode {
  if (opening.error !== null) {
    return (
      <div class="opening-failed" role="alert">
        <h3>This work item did not open</h3>
        <p class="opening-why">{opening.error}</p>
        <div class="opening-actions">
          <button type="button" class="conn-primary" data-action="open-retry" onClick={actions.retry}>
            Try again
          </button>
          <button type="button" class="opening-back" data-action="open-back" onClick={actions.back}>
            Back to the list
          </button>
        </div>
      </div>
    );
  }

  // The placeholder is drawn as the conversation is: the timeline's rows, replies as lines of text across the column and messages as bubbles.
  return (
    <div class="opening" role="status" aria-busy="true">
      <ul class="timeline">
        <li class="opening-note">
          <span class="codicon codicon-loading codicon-modifier-spin" aria-hidden="true"></span>
          <span>Opening…</span>
        </li>
        {PLACEHOLDER.map((row) =>
          typeof row === 'string' ? (
            <li class="message" aria-hidden="true">
              <div class="bubble">
                <div class="box opening-box" style={{ width: row }}></div>
              </div>
            </li>
          ) : (
            <li class="reply" aria-hidden="true">
              <span class="dot"></span>
              <div class="body">
                {row.map((paragraph) => (
                  <p class="opening-lines">
                    {paragraph.map((width) => (
                      <span class="opening-line" style={{ width: `${width}%` }}></span>
                    ))}
                  </p>
                ))}
              </div>
              <div class="meta"></div>
            </li>
          ),
        )}
      </ul>
    </div>
  );
}

/** The placeholder's rows: a message as its bubble's width, a reply as its paragraphs' line widths in percent of the column, the last line shorter. */
const PLACEHOLDER: (string | number[][])[] = ['9em', [[100, 96, 98, 62]], '15em', [[97, 100, 88], [94, 45]], '6em', [[99, 70]]];

/**
 * The tab strip in the place of the work item's own while it opens: Chat where the tabs hold it, then Changes and Console, dimmed and
 * inert, so the strip keeps its height and the work item's own replaces it in place. `column` for the strip atop the column right of the conversation.
 */
export function renderOpeningTabs(column: boolean): VNode {
  const labels = column ? ['Changes', 'Console'] : ['Chat', 'Changes', 'Console'];

  return (
    <nav class={`tabs opening-tabs${column ? ' side-switch' : ''}`} aria-hidden="true">
      {labels.map((label, index) => (
        <button type="button" class={`tab${index === 0 ? ' selected' : ''}`} tabindex={-1} disabled>
          {label}
        </button>
      ))}
    </nav>
  );
}

/** The column right of the conversation while the work item opens: a loading note, or nothing once the open failed, whose reason the conversation's place shows. */
export function renderOpeningSide(opening: Opening): VNode | null {
  if (opening.error !== null) {
    return null;
  }

  return (
    <div class="opening opening-side" aria-busy="true">
      <p class="opening-note">
        <span class="codicon codicon-loading codicon-modifier-spin" aria-hidden="true"></span> Loading…
      </p>
      <div class="opening-skeleton"></div>
      <div class="opening-skeleton short"></div>
    </div>
  );
}
