// The composer of the shown work item (architecture.md § Web page): what its box holds and what each of its controls does. Its parts keep their
// own work: the kept drafts (drafts.ts), the sends (messageSends.ts), the attached files (attachments.tsx) and files dropped on the page
// (fileDrop.ts), dictation (dictation.ts), the `@` and `/` list (composerList.ts), the context meter's menu (contextMenu.ts) and New session in this
// work item…'s draft (newSessionDraft.ts).
import { createRef } from 'preact';
import type { ComponentProps } from 'preact';
import type { MessageView } from '@switchboard/protocol';
import type { Route as Declared } from '@switchboard/core/route';
import type { Called } from '../connection/call.js';
import type { Answer, RequestDeps } from '../connection/request.js';
import { mount } from '../shell/island.js';
import type { PageState } from '../shell/pageState.js';
import type { PageUiState } from '../shell/pageUiState.js';
import type { SelectionSlice } from '../shell/selection.js';
import { attachments } from './attachments.js';
import type { Attached } from './attachments.js';
import type { QuestionsChip } from './cardLinks.js';
import { Composer, DraftNote, renderEndedNote } from './composer.js';
import type { ComposerActions, EndedNoteActions } from './composer.js';
import { composerInput, mentionOf, sentTexts } from './composerInput.js';
import { composerList } from './composerList.js';
import { contextMenu } from './contextMenu.js';
import { Dictation, speechRecognition } from './dictation.js';
import { draftOf, isDictated, keepDictated, keepDraft } from './drafts.js';
import { fileDrop } from './fileDrop.js';
import { messageSends } from './messageSends.js';
import { newSessionDraft } from './newSessionDraft.js';

/** How long the composer says a message sent from the History or Artifacts tab went. */
export const SENT_NOTE_MS = 4_000;
const SENT = 'Sent. Its reply shows on the Chat tab.';

/** What the composer reads of the page's state: the shown session and its scope, and the messages Up and Down recall. */
type ComposerPage = Pick<PageState, 'connected' | 'items' | 'key' | 'scope' | 'session'>;

export interface ComposerInputs {
  /** The composer's host and the host of the note above it. */
  host: HTMLElement;
  note: HTMLElement;
  view: Pick<PageUiState, 'newDraft'>;
  page(): ComposerPage;
  selection: Pick<SelectionSlice, 'choice' | 'latest' | 'followCurrent'>;
  /** The work item the page asks to show; null before any choice. */
  wanted(): number | null;
  /** The connection's state, for the box's placeholder while it cannot send. */
  connection(): string;
  requests: RequestDeps;
  callRoute<I extends Record<string, unknown>, O>(route: Declared<I, O>, input: NoInfer<I>): Promise<Called<O, Answer>>;
  callRetrying<I extends Record<string, unknown>, O>(route: Declared<I, O>, build: () => NoInfer<I>, retryFor: number): Promise<Called<O, Answer>>;
  newOp(): string;
  /** The chip of questions waiting, which the composer draws. */
  chip(): ComponentProps<typeof QuestionsChip>;
  /** Whether the ended session's Resume is on its way. */
  resuming(): boolean;
  /** Resume and Show current session in the note above the composer. */
  ended: EndedNoteActions;
  /** Shows why something was refused or failed in the toast, or with null hides a refusal shown there. */
  showError(text: string | null): void;
  /** Says something in the toast. */
  say(text: string): void;
  /** Whether the tabs fold into the conversation's and another tab shows, which hides the composer. */
  offConversation(): boolean;
  /** Whether the conversation itself shows, not a tab over it. */
  homeShown(): boolean;
  /** Shows the conversation's tab as the operator's choice. */
  showHome(): void;
  /** Chooses the conversation's tab, for a draw to follow. */
  chooseHome(): void;
  /** The server answered 401: the connection asks whether the sign-in is gone. */
  expired(): void;
  /** Keeps the conversation at its end, where it was, as the box grows; and brings it there for a send. */
  followEnd(): void;
  toEnd(): void;
  /** Draws the page. */
  draw(): void;
  signal: AbortSignal;
}

export function composerFeature(inputs: ComposerInputs) {
  const { host, view, page, showError, signal } = inputs;
  const box = createRef<HTMLTextAreaElement>();
  const meterHost = createRef<HTMLSpanElement>();
  /** The work item whose draft the box holds. */
  let shown: number | null = null;
  let text = '';
  /** Dictated words that may still change. */
  let live = '';
  /** Whether a message is on its way: the box is read-only until the server answers, and taken, it empties. */
  let sending = false;
  let sent = false;
  let sentTimer: ReturnType<typeof setTimeout> | undefined;
  const editing = composerInput();
  // Why a message of another work item was not sent, shown when the composer shows that work item again.
  const errors = new Map<number, string>();
  // Returns that arrived while the composer was sending, put back once it answered.
  const held: Array<{ text: string; error: string; workItemId: number | null; dictated: boolean }> = [];

  /** Says why a work item's message or file was refused: above its box now, or when it shows again. */
  const refuse = (workItemId: number | null, error: string): void => {
    if (workItemId === shown) {
      showError(error);
    } else if (workItemId !== null) {
      errors.set(workItemId, error);
    }
  };
  const sends = messageSends({ callRetrying: inputs.callRetrying, newOp: inputs.newOp });
  const files = attachments({ ...inputs.requests, shown: () => shown, refused: refuse, changed: () => draw(), expired: inputs.expired });
  const shownFiles = (): Attached[] => (shown === null ? [] : files.of(shown));
  const newSession = newSessionDraft({
    view,
    page,
    selection: inputs.selection,
    wanted: inputs.wanted,
    callRoute: inputs.callRoute,
    callRetrying: inputs.callRetrying,
    newOp: inputs.newOp,
    text: () => text,
    restoreBox: () => {
      text = shown === null ? '' : draftOf(shown);
      editing.reset();
      showError(null);
    },
    showError,
    draw: inputs.draw,
  });
  /** Whether the session shown takes a message from the box; New session in this work item…'s draft has no session yet. */
  const talks = (): boolean => page().connected && page().session?.conversation === 'full' && !newSession.shown();
  const list = composerList({
    page,
    selection: inputs.selection,
    requests: inputs.requests,
    callRoute: inputs.callRoute,
    editing,
    box,
    text: () => text,
    put: (chosen) => {
      text = chosen;
      draw();
    },
    chosen: () => {
      draw();
      keep();
    },
    drafting: () => newSession.shown(),
    draw: () => draw(),
  });
  const meter = contextMenu({ page, compactable: talks, callRoute: inputs.callRoute, newOp: inputs.newOp, shown: () => shown, refused: refuse, host: () => meterHost.current, draw: () => draw(), signal });
  // Dictation into the box with the browser's speech recognition; while it is on, the composer shows on every tab, so you see that it is on.
  const dictation = new Dictation(speechRecognition(window), {
    lang: () => navigator.language,
    interim: (words) => {
      live = words;
      draw();
      // The box grew or shrank under the conversation, which stays at its end.
      inputs.followEnd();
    },
    final: (words) => {
      const element = box.current;

      if (shown === null || element === null) {
        return;
      }

      const { selectionStart, selectionEnd, selectionDirection } = element;

      // Heard words join the end of the box, and the caret and selection stay where they were; setRangeText keeps a selection's ends but not
      // its direction.
      element.setRangeText(element.value === '' || /\s$/.test(element.value) ? words : ` ${words}`, element.value.length, element.value.length, 'preserve');
      element.setSelectionRange(selectionStart, selectionEnd, selectionDirection ?? undefined);
      text = element.value;
      keepDictated(shown, true);
      // An open list was for the text before the words.
      editing.changed(text);
      list.close();
      keep();
      draw();
    },
    changed: () => inputs.draw(),
    failed: (error) => showError(error),
  });

  /** Keeps the box's text as the shown work item's draft, or New session in this work item…'s, which waits apart for its session. */
  const keep = (): void => {
    if (newSession.shown()) {
      newSession.keep();
    } else if (shown !== null && !sending) {
      keepDraft(shown, text);
    }
  };
  /** Whether the composer takes files now: a conversation shown whose session can take a message. */
  const canAttach = (): boolean => {
    const state = page();

    return shown !== null && state.key !== null && state.scope !== null && state.connected && state.session?.conversation === 'full';
  };
  // New session in this work item…'s draft sends its text alone, with no session yet to take files or commands.
  const canSend = (): boolean =>
    page().connected && !sending && (newSession.shown() ? !newSession.sending() && text.trim() !== '' : page().session?.conversation === 'full' && !shownFiles().some((one) => one.path === null) && (text.trim() !== '' || shownFiles().length > 0));
  /** The box's placeholder: what it types, or why it cannot send. */
  const placeholder = (state: ComposerPage, full: boolean): string =>
    newSession.shown()
      ? 'First message of the new session…'
      : full
        ? 'Message…'
        : state.scope?.earlier === true
          ? 'Switch to the current session to send a message.'
          : state.session?.state === 'ended' && state.session.conversation !== 'none'
            ? 'Resume the session to send a message.'
            : (state.session?.reason ?? (state.connected ? 'No session has started yet.' : inputs.connection() === 'offline' ? 'Messages cannot be sent while offline.' : inputs.connection() === 'signedOut' ? 'Signed out.' : 'Connecting to the server…'));
  /** Draws the composer and the note above it from the shown work item's state. */
  const draw = (): void => {
    const state = page();
    const drafting = newSession.shown();
    // The draft's composer types the new conversation's first message; the mic stays with the sessions.
    const full = talks() || (state.connected && drafting);

    host.hidden = state.scope === null;
    host.classList.toggle('sending', sending || newSession.sending());
    host.classList.toggle('live-showing', live !== '');
    mount(
      host,
      <Composer
        view={{
          chip: inputs.chip(),
          sent,
          menu: list.shown(),
          files: shownFiles(),
          text,
          live,
          placeholder: placeholder(state, full),
          disabled: !full,
          readOnly: sending || newSession.sending(),
          attach: talks(),
          send: canSend(),
          meter: meter.meter(),
          mic: talks() && dictation.supported ? { state: dictation.state, start: startDictation, stop: () => dictation.stop() } : null,
          box,
          meterHost,
        }}
        actions={actions}
      />,
    );
    // An ended session's note sits just above the composer, with Resume, so it shows only where the composer does; the page resumes it in the
    // terminal holder, or a Codex thread in its daemon, without a terminal.
    mount(
      inputs.note,
      drafting ? (
        <DraftNote
          draft={view.newDraft!}
          provider={(id) => {
            newSession.provider(id);
            inputs.draw();
            box.current?.focus();
          }}
          cancel={() => {
            newSession.leave();
            inputs.draw();
          }}
        />
      ) : (
        renderEndedNote(state.session, inputs.resuming(), inputs.ended, state.scope?.earlier === true ? (state.scope.workItemId ?? null) : null)
      ),
    );
  };
  /** Attaches files picked, pasted or dropped to the shown work item. */
  const attach = (picked: readonly File[]): void => {
    const state = page();

    if (!canAttach() || picked.length === 0) {
      return;
    }

    const refused = files.add(shown!, state.key!, state.scope!.scopeGen, picked);

    if (refused.length > 0) {
      showError(refused.join(' '));
    }

    draw();
  };
  /** A message sent from another tab leaves that tab shown, with a short line that it went. */
  const confirmSent = (): void => {
    clearTimeout(sentTimer);

    // Where the tabs fold into the conversation's, the composer hides off the Chat tab, so the toast says it there.
    if (inputs.offConversation()) {
      sent = false;
      inputs.say(SENT);
      return;
    }

    // The maximized column shows a tab over the conversation, with the composer below it while the mic is on.
    sent = !inputs.homeShown();

    if (sent) {
      sentTimer = setTimeout(() => {
        sent = false;
        draw();
      }, SENT_NOTE_MS);
    }
  };
  /** Puts a message's text that was not sent back in its own work item's draft, below what is there, with why; dictated text keeps the draft dictated. */
  const giveBack = (workItemId: number | null, message: string, error: string, dictated = false): void => {
    const below = (draft: string): string => (message === '' ? draft : draft.trim() === '' ? message : `${draft.replace(/\n+$/, '')}\n\n${message}`);

    if (workItemId === null || workItemId === shown) {
      if (sending) {
        held.push({ text: message, error, workItemId, dictated });
        return;
      }

      if (dictated && message !== '' && shown !== null) {
        keepDictated(shown, true);
      }

      text = below(text);
      editing.changed(text);
      list.close();
      showError(error);
      keep();
      draw();
      return;
    }

    const draft = below(draftOf(workItemId));

    if (draft !== '') {
      keepDraft(workItemId, draft);
    }

    if (dictated && message !== '') {
      keepDictated(workItemId, true);
    }

    errors.set(workItemId, error);
  };
  const submit = async (): Promise<void> => {
    const state = page();

    if (newSession.shown()) {
      await newSession.send();
      draw();
      return;
    }

    if (!canSend() || state.scope === null || state.session === null) {
      return;
    }

    // Attached files go as mentions after the text.
    const attached = shownFiles().slice();
    const typed = text;
    const mentions = attached.flatMap((one) => mentionOf(one.path!.replaceAll('\\', '/')) ?? []);
    const message = mentions.length === 0 ? typed : typed.trim() === '' ? mentions.join(' ') : `${typed.replace(/\s+$/, '')} ${mentions.join(' ')}`;
    const command = editing.asCommand(message);
    const from = shown;

    // Words heard after Send are not part of the message.
    dictation.abort();
    sending = true;
    // A list open or asked for belongs to the text being sent.
    list.close();
    draw();

    // A draft with dictated words goes as dictated (architecture.md § Dictation).
    const dictated = from !== null && isDictated(from);
    const outcome = sends.send(from, () => page().scope?.scopeGen ?? -1, { sessionId: state.session.id, launch: state.session.launch }, message, command, dictated);

    inputs.toEnd();

    const answer = await outcome;

    sending = false;

    if ('taken' in answer) {
      if (from !== null) {
        keepDictated(from, false);
      }

      if (from === shown) {
        text = '';
        editing.changed(text);
        showError(null);
        confirmSent();
      }

      if (from !== null) {
        keepDraft(from, '');
        // Files attached while it was sent stay for the next message.
        files.sent(from, attached);
      }

      keep();
    } else if ('refused' in answer) {
      // Refused before its send answered: the text stays where it was typed, with why; its files stay attached, so only the typed text goes back.
      if (from === shown) {
        showError(answer.refused);
      } else {
        giveBack(from, typed, answer.refused, dictated);
      }
    } else if (from === shown) {
      showError(answer.failed);
    } else {
      giveBack(from, '', answer.failed);
    }

    for (const one of held.splice(0)) {
      giveBack(one.workItemId, one.text, one.error, one.dictated);
    }

    editing.changed(text);
    draw();
  };
  /** The mic starts dictation; not while a message is on its way, whose box empties once it is taken. */
  const startDictation = (): void => {
    if (sending) {
      return;
    }

    showError(null);
    dictation.start();
  };
  const actions: ComposerActions = {
    input: (element) => {
      text = element.value;
      editing.changed(text);
      draw();
      keep();
      void list.follow();

      // A box emptied holds no dictated words any more.
      if (text === '' && shown !== null) {
        keepDictated(shown, false);
      }
    },
    key: (event, element) => {
      // Keys an input method composes with are its own: they neither pick from the list nor send. Some browsers mark its Enter only with key code 229.
      if (event.isComposing || event.keyCode === 229) {
        return;
      }

      if (list.key(event)) {
        return;
      }

      // Up and Down at the box's first and last lines walk the session's earlier messages, and give the draft back after the newest.
      // A recalled `/name` goes escaped; the draft given back after the newest keeps the command chosen in it.
      if ((event.key === 'ArrowUp' && !element.value.slice(0, element.selectionStart).includes('\n')) || (event.key === 'ArrowDown' && editing.walking && !element.value.slice(element.selectionEnd).includes('\n'))) {
        const recalled = editing.recall(event.key === 'ArrowUp', element.value, sentTexts(page().items));

        if (recalled === null) {
          return;
        }

        text = recalled;
        event.preventDefault();
        draw();
        return;
      }

      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault();
        void submit();
      }
    },
    // Files pasted with no text beside them are attached; text pasted with a picture, as from a web page, stays text.
    paste: (event) => {
      const data = event.clipboardData;
      const pasted = [...(data?.files ?? [])];

      if (data === null || pasted.length === 0 || [...data.types].includes('text/plain')) {
        return;
      }

      event.preventDefault();
      attach(pasted);
    },
    choose: (index) => list.choose(index),
    send: () => void submit(),
    pick: (picker) => {
      if (canAttach()) {
        picker.click();
      }
    },
    attach,
    // A chip's remove button drops its file and ends its upload.
    remove: (id) => {
      if (shown === null || !files.remove(shown, id)) {
        return;
      }

      draw();
      box.current?.focus();
    },
    slash: () => {
      if (text === '' && box.current?.disabled === false && !newSession.shown()) {
        text = '/';
        editing.changed(text);
        draw();
        box.current.focus();
        box.current.setSelectionRange(1, 1);
        void list.follow();
      }
    },
  };

  fileDrop({
    host,
    canAttach,
    // Files dropped on another tab, where the tabs fold and the composer hides, show the Chat tab, so their chips show.
    dropped: (picked) => {
      if (inputs.offConversation() && canAttach()) {
        inputs.showHome();
      }

      attach(picked);
    },
    signal,
  });
  // The keyboard opening or the phone turning changes the box's tallest.
  (typeof visualViewport === 'object' && visualViewport !== null ? visualViewport : window).addEventListener('resize', () => draw(), { signal });
  // Dictation stops when the page is hidden, as when you switch apps.
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && dictation.abort(), { signal });
  // A press in a website's frame, an artifact's frame or another window sends the page no pointerdown, only its window's blur, so the list and the
  // meter's menu close then; a list still on its way is dropped.
  window.addEventListener(
    'blur',
    () => {
      list.dismiss();
      meter.close();
    },
    { signal },
  );

  return {
    /** The composer follows the selected work item: its own draft, enabled only for a session it can talk to. */
    update(): void {
      const state = page();
      const id = state.scope?.workItemId ?? null;

      if (id !== shown) {
        // Set first: stopping dictation draws the page, which updates the composer again.
        shown = id;
        // Dictation belongs to the work item it was started in; New session in this work item…'s draft to the work item it was chosen in.
        dictation.abort();

        const restored = newSession.follow(id);

        text = restored ?? (id === null ? '' : draftOf(id));
        editing.reset();
        showError(id === null ? null : (errors.get(id) ?? null));
        list.close();
        meter.reset();

        if (id !== null) {
          errors.delete(id);
        }
      }

      // Dictation stops when the session can no longer take a message.
      if (!talks()) {
        dictation.abort();
      }

      draw();
    },
    draw,
    /** Whether dictation is on, which shows the composer on every tab. */
    dictating: (): boolean => dictation.state !== 'off',
    /** Stops dictation at once, adding nothing more, as when the page leaves the conversation. */
    stopDictation: (): void => dictation.abort(),
    /** A quote of lines joins the end of the message being written, after a blank line, and the box takes the focus. */
    quote(lines: string): void {
      text = text.trim() === '' ? lines : `${text.replace(/\s+$/, '')}\n\n${lines}`;
      editing.changed(text);
      draw();
      box.current?.setSelectionRange(text.length, text.length);
      keep();
      box.current?.focus();
    },
    giveBack,
    /** A not-sent event for a message no card took: its text goes back to its own work item's draft when it is this page's or the server gives it back. */
    notSent(message: MessageView, error: string, back: boolean): void {
      if (sends.notSent(message, error, back)) {
        giveBack(message.workItemId, message.text, error, message.origin === 'voice');
      }
    },
    takeUnsent: (messageId: string): string | undefined => sends.takeUnsent(messageId),
    /**
     * The dropdown's New session in this work item…: an empty draft in the shown work item, its composer focused; nothing starts until its first
     * message is sent. The work item's own draft is kept for when the page goes back to its session.
     */
    newSession(): void {
      const workItemId = page().scope?.workItemId ?? null;

      if (workItemId === null) {
        inputs.draw();
        return;
      }

      keep();
      text = '';
      newSession.start(workItemId);
      inputs.chooseHome();
      editing.reset();
      list.close();
      showError(null);
      inputs.draw();
      box.current?.focus();
    },
    /** The page chose another work item or session: New session in this work item…'s draft goes unsent, and the list closes. */
    leave(): void {
      newSession.leave();
      list.close();
      draw();
    },
    close(): void {
      clearTimeout(sentTimer);
      dictation.abort();
    },
  };
}

export type ComposerFeature = ReturnType<typeof composerFeature>;
