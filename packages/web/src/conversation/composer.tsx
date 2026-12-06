// The composer's parts (architecture.md § Web page): its box and footer, its `@` and `/` lists, its mic button and the ended session's note
// above it.
import type { ComponentProps, VNode } from 'preact';
import { QuestionsChip } from './cardLinks.js';
import { ContextMeter } from './contextMeter.js';
import { MicButton } from './voiceControls.js';

/** The composer's parts drawn with it: the chip of questions waiting, the context meter, which a page with no session has none of, and the mic. */
export interface ComposerParts {
  chip: ComponentProps<typeof QuestionsChip> | null;
  meter: ComponentProps<typeof ContextMeter> | null;
  mic: ComponentProps<typeof MicButton> | null;
}
import type { PageState } from '../shell/pageState.js';
import type { NewDraft } from './newDraft.js';
import { ProviderMark } from '../shell/providerIcons.js';

/**
 * The composer: its Sent line over the box; in the box the lists, the chips, the text and live words, and the footer's controls. Drawn again
 * with its parts, the chip of questions waiting, the context meter and the mic; the rest the page changes itself.
 */
export function renderComposer({ chip, meter, mic }: ComposerParts): VNode {
  return (
    <>
      {/* While a card that can be answered is out of view, how many of its questions wait (PRD R103). */}
      {chip === null ? null : <QuestionsChip {...chip} />}
      <div class="composer-sent" role="status" hidden>
        <span class="codicon codicon-check" aria-hidden="true"></span>
        <span>Sent. Its reply shows on the Chat tab.</span>
      </div>
      <div class="composer">
        <div class="glass composer-menu" id="composer-list" role="listbox" hidden></div>
        <div class="attachments" role="list" aria-label="Attached files" hidden></div>
        <div class="composer-input">
          <div class="live-mirror">
            <span class="mirror-text" aria-hidden="true"></span>
            <span class="live-words" aria-live="polite" hidden></span>
          </div>
          {/* The box names the list it completes from and its active option, as a combobox does; a textarea may not take that role. */}
          <textarea rows={1} aria-label="Message" aria-autocomplete="list" aria-controls="composer-list"></textarea>
        </div>
        <div class="composer-footer">
          <div class="composer-controls">
            <button class="composer-tool attach" type="button" title="Attach files…" aria-label="Attach files">
              <span class="codicon codicon-attach" aria-hidden="true"></span>
            </button>
            <input class="attach-input" type="file" multiple hidden tabindex={-1} aria-hidden="true" />
            <button class="composer-tool slash" type="button" title="Show slash commands (/)" aria-label="Show slash commands">
              <span class="slash-glyph">/</span>
            </button>
            <span class="context-meter">{meter === null ? null : <ContextMeter {...meter} />}</span>
          </div>
          <div class="composer-end">
            <span class="composer-mic">{mic === null ? null : <MicButton {...mic} />}</span>
            <button class="send" type="button" title="Send (Enter)" aria-label="Send" disabled>
              <span class="codicon codicon-arrow-up"></span>
            </button>
          </div>
        </div>
      </div>
    </>
  );
}

/** What the composer's list shows: files and folders after `@`, or the session's slash commands after `/`, the active one marked. */
export type ComposerMenu = { kind: 'files'; items: Array<{ path: string; dir: boolean }> } | { kind: 'commands'; items: Array<{ name: string; description: string }> };

/** The id of the composer list's option at `index`, which the box names as its active one. */
export const composerOptionId = (index: number): string => `composer-option-${index}`;

/** The composer's `@` or `/` list, or what found nothing as an option that cannot be chosen. */
export function renderComposerMenu(menu: ComposerMenu, active: number): VNode {
  if (menu.items.length === 0) {
    return (
      <div class="menu-empty" role="option" aria-disabled="true" aria-selected="false">
        {menu.kind === 'files' ? 'No matching files' : 'No matching commands'}
      </div>
    );
  }

  return (
    <>
      {menu.kind === 'files'
        ? menu.items.map((item, index) => (
            <div class={`menu-item${index === active ? ' active' : ''}`} id={composerOptionId(index)} role="option" aria-selected={index === active} data-index={String(index)}>
              <span class={`codicon codicon-${item.dir ? 'folder' : 'file'}`}></span>
              <span class="menu-name">{item.path}</span>
            </div>
          ))
        : menu.items.map((item, index) => (
            <div class={`menu-item command${index === active ? ' active' : ''}`} id={composerOptionId(index)} role="option" aria-selected={index === active} data-index={String(index)}>
              <span class="menu-label">/{item.name}</span>
              {item.description === '' ? null : <span class="menu-description">{item.description}</span>}
            </div>
          ))}
    </>
  );
}

/**
 * The note above the composer while the session has ended, with Resume; a session the page cannot talk to at all
 * (`none`) gets only its reason. A session that still takes a message (`full`, a Codex app-server thread) resumes on one, so the note says
 * either works; a read-only one resumes only by Resume.
 */
export function renderEndedNote(session: PageState['session'], resuming: boolean, earlierOf: number | null = null): VNode | null {
  // An earlier session of work item `earlierOf` is only read, so it offers no Resume, ended or not, but a way back to the current one.
  if (earlierOf !== null && session !== null) {
    return (
      <div class="session-note" role="status">
        <span class="codicon codicon-history state-icon tone-muted" aria-hidden="true"></span>
        <span class="session-note-text">Earlier session, read-only.</span>
        <button type="button" class="session-resume" data-action="select" data-work-item={String(earlierOf)}>
          Show current session
        </button>
      </div>
    );
  }

  if (session?.state !== 'ended') {
    return null;
  }

  const resumable = session.conversation !== 'none';

  return (
    <div class="session-note" role="status">
      <span class="codicon codicon-stop-circle state-icon tone-muted" aria-hidden="true"></span>
      <span class="session-note-text">{session.conversation === 'full' ? 'The session has ended. Send a message or press Resume to continue it.' : resumable ? 'The session has ended. Resume it to send a message.' : (session.reason ?? 'The session has ended.')}</span>
      {resumable ? (
        <button type="button" class="session-resume" data-action="resume" disabled={resuming}>
          {resuming ? 'Resuming…' : 'Resume'}
        </button>
      ) : null}
    </div>
  );
}


/**
 * The note above the composer while New session in this work item…'s draft shows: that nothing has started yet, the New session form's provider switch while
 * more than one provider is installed, and Cancel, which goes back to the current session and starts nothing.
 */
export function renderDraftNote(draft: NewDraft): VNode {
  const installed = draft.installed ?? [];

  return (
    <div class="session-note draft-note" role="status">
      <span class="codicon codicon-add state-icon tone-muted" aria-hidden="true"></span>
      <span class="session-note-text">{draft.sending ? 'Starting the session…' : 'New session. It starts when you send the first message.'}</span>
      {installed.length > 1 ? (
        <div class="provider-switch" role="group" aria-label="Provider">
          {installed.map((one) => (
            <button type="button" class="provider-option" data-action="draft-provider" data-provider={one.id} aria-pressed={one.id === draft.provider} disabled={draft.sending}>
              <ProviderMark provider={one.id} mark={one} class="provider-option-mark" />
              <span>{one.label}</span>
            </button>
          ))}
        </div>
      ) : null}
      <button type="button" class="session-resume" data-action="draft-cancel" disabled={draft.sending}>
        Cancel
      </button>
    </div>
  );
}
