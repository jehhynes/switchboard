// The composer of the shown work item (architecture.md § Web page): what its box holds and what each of its controls does. The `composer`
// slice holds the work item whose draft the box holds, its text, the live words, whether a message is on its way and what was not sent; only
// this module writes it, and it draws the composer again on each change of it or of its parts' slices. Its parts keep their own work: the kept
// drafts (drafts.ts), the sends (messageSends.ts), the attached files (attachments.tsx) and files dropped on the page (fileDrop.ts), dictation
// (dictation.ts), the `@` and `/` list (composerList.ts), the context meter's menu (contextMenu.ts) and New session in this work item…'s
// draft (newSessionDraft.ts).
import { createRef } from 'preact';
import type { ComponentProps, VNode } from 'preact';
import type { MessageView } from '@switchboard/protocol';
import { mount } from '../shell/island.js';
import type { PageState } from '../shell/pageState.js';
import type { SelectionSlice } from '../shell/selection.js';
import type { Store } from '../shell/store.js';
import { clearToast, showToast } from '../shell/toast.js';
import { attachments } from './attachments.js';
import type { Attached } from './attachments.js';
import type { QuestionsChip } from './cardLinks.js';
import { Composer, DraftNote } from './composer.js';
import type { ComposerActions } from './composer.js';
import { composerInput, mentionOf, sentTexts } from './composerInput.js';
import { composerList } from './composerList.js';
import type { Chosen } from './composerList.js';
import type { ComposerServer } from './composerServer.js';
import { contextMenu } from './contextMenu.js';
import { Dictation, speechRecognition } from './dictation.js';
import { draftOf, isDictated, keepDictated, keepDraft } from './drafts.js';
import { fileDrop } from './fileDrop.js';
import { messageSends } from './messageSends.js';
import { newSessionDraft } from './newSessionDraft.js';
import type { MicState } from './voiceControls.js';

/** How long the composer says a message sent from the History or Artifacts tab went. */
export const SENT_NOTE_MS = 4_000;
const SENT = 'Sent. Its reply shows on the Chat tab.';

/**
 * What the composer reads of the page that no slice holds yet, and the one page command it gives: the shown session, its scope and the messages
 * Up and Down recall; the connection's state; the chip of questions waiting (cardLinks.tsx), which the composer draws; and where the conversation shows.
 */
export interface ComposerPage {
  state(): Pick<PageState, 'connected' | 'items' | 'key' | 'scope' | 'session'>;
  /** The connection's state, for the box's placeholder while it cannot send. */
  connection(): string;
  cards: { chip(): ComponentProps<typeof QuestionsChip>; subscribe(listener: () => void): () => void };
  /** Whether the tabs fold into the conversation's and another tab shows, which hides the composer. */
  offConversation(): boolean;
  /** Whether the conversation itself shows, not a tab over it. */
  homeShown(): boolean;
  /** Shows the conversation's tab as the operator's choice. */
  showHome(): void;
}

/** A message's text given back while a send was on its way, put back once it answered. */
interface Held {
  readonly text: string;
  readonly error: string;
  readonly workItemId: number | null;
  readonly dictated: boolean;
}

/** The composer's state. */
export interface ComposerState {
  /** The work item whose draft the box holds. */
  readonly workItemId: number | null;
  readonly text: string;
  /** Dictated words that may still change. */
  readonly live: string;
  /** Whether a message is on its way: the box is read-only until the server answers, and taken, it empties. */
  readonly sending: boolean;
  /** Whether the Sent line shows, for a message sent from another tab. */
  readonly sent: boolean;
  readonly dictation: MicState;
  /** Why a message of another work item was not sent, shown when the composer shows that work item again. */
  readonly errors: ReadonlyMap<number, string>;
  /** Messages given back while the composer was sending. */
  readonly held: readonly Held[];
}

/**
 * Adds the composer's slices to the store and draws it into `host`. `selection` is the page's choice of a work item or session, which New
 * session in this work item… and the `@` list consult; `signal` ends its listeners with the page.
 */
export function composerFeature(store: Store, host: HTMLElement, server: ComposerServer, page: ComposerPage, selection: Pick<SelectionSlice, 'choice' | 'latest' | 'followCurrent' | 'wanted'>, signal: AbortSignal) {
  const slice = store.own<'composer', ComposerState>('composer', { workItemId: null, text: '', live: '', sending: false, sent: false, dictation: 'off', errors: new Map(), held: [] });
  const set = (change: Partial<ComposerState>): void => slice.set({ ...slice.get(), ...change });
  const shown = (): number | null => slice.get().workItemId;
  const text = (): string => slice.get().text;
  const box = createRef<HTMLTextAreaElement>();
  const meterHost = createRef<HTMLSpanElement>();
  let sentTimer: ReturnType<typeof setTimeout> | undefined;
  const editing = composerInput();
  const withError = (workItemId: number, error: string | null): ReadonlyMap<number, string> => {
    const errors = new Map(slice.get().errors);

    if (error === null) {
      errors.delete(workItemId);
    } else {
      errors.set(workItemId, error);
    }

    return errors;
  };
  /** Shows why something was refused or failed in the toast, or with null hides a refusal shown there. */
  const showError = (error: string | null): void => (error === null ? clearToast('warning') : showToast(error));

  /** Says why a work item's message or file was refused: above its box now, or when it shows again. */
  const refuse = (workItemId: number | null, error: string): void => {
    if (workItemId === shown()) {
      showError(error);
    } else if (workItemId !== null) {
      set({ errors: withError(workItemId, error) });
    }
  };
  const sends = messageSends(server);
  const files = attachments(store, { ...server.requests, refused: refuse, expired: server.expired });
  const shownFiles = (): readonly Attached[] => (shown() === null ? [] : files.of(shown()!));
  const newSession = newSessionDraft(store, server, page.state, selection);
  /** Puts the work item's own draft back in the box once New session in this work item…'s draft left. */
  const restoreBox = (): void => {
    set({ text: shown() === null ? '' : draftOf(shown()!) });
    editing.reset();
    showError(null);
  };
  /** Whether the session shown takes a message from the box; New session in this work item…'s draft has no session yet. */
  const talks = (): boolean => page.state().connected && page.state().session?.conversation === 'full' && !newSession.shown();
  const list = composerList(store, server, page.state, selection, editing);
  const meter = contextMenu(store, server, page.state, meterHost, signal);
  /** The `@` picker and the `/` list follow the text before the caret. */
  const follow = (): Promise<void> => list.follow(text(), box.current?.selectionStart ?? text().length, newSession.shown());
  // Dictation into the box with the browser's speech recognition; while it is on, the composer shows on every tab, so you see that it is on.
  const dictation = new Dictation(speechRecognition(window), {
    lang: () => navigator.language,
    interim: (words) => set({ live: words }),
    final: (words) => {
      const element = box.current;
      const workItemId = shown();

      if (workItemId === null || element === null) {
        return;
      }

      const { selectionStart, selectionEnd, selectionDirection } = element;

      // Heard words join the end of the box, and the caret and selection stay where they were; setRangeText keeps a selection's ends but not
      // its direction.
      element.setRangeText(element.value === '' || /\s$/.test(element.value) ? words : ` ${words}`, element.value.length, element.value.length, 'preserve');
      element.setSelectionRange(selectionStart, selectionEnd, selectionDirection ?? undefined);
      keepDictated(workItemId, true);
      // The box's text first, so drawing it keeps the words and the selection; an open list was for the text before the words.
      set({ text: element.value });
      editing.changed(element.value);
      list.close();
      keep();
    },
    state: () => slice.get().dictation,
    set: (mic) => mic !== slice.get().dictation && set({ dictation: mic }),
    failed: (error) => showError(error),
  });

  /** Keeps the box's text as the shown work item's draft, or New session in this work item…'s, which waits apart for its session. */
  const keep = (): void => {
    const { workItemId, text: typed, sending } = slice.get();

    if (newSession.shown()) {
      newSession.keep(typed);
    } else if (workItemId !== null && !sending) {
      keepDraft(workItemId, typed);
    }
  };
  /** Whether the composer takes files now: a conversation shown whose session can take a message. */
  const canAttach = (): boolean => {
    const state = page.state();

    return shown() !== null && state.key !== null && state.scope !== null && state.connected && state.session?.conversation === 'full';
  };
  // New session in this work item…'s draft sends its text alone, with no session yet to take files or commands.
  const canSend = (): boolean =>
    page.state().connected &&
    !slice.get().sending &&
    (newSession.shown() ? !newSession.sending() && text().trim() !== '' : page.state().session?.conversation === 'full' && !shownFiles().some((one) => one.path === null) && (text().trim() !== '' || shownFiles().length > 0));
  /** The box's placeholder: what it types, or why it cannot send. */
  const placeholder = (state: ReturnType<ComposerPage['state']>, full: boolean): string =>
    newSession.shown()
      ? 'First message of the new session…'
      : full
        ? 'Message…'
        : state.scope?.earlier === true
          ? 'Switch to the current session to send a message.'
          : state.session?.state === 'ended' && state.session.conversation !== 'none'
            ? 'Resume the session to send a message.'
            : (state.session?.reason ?? (state.connected ? 'No session has started yet.' : page.connection() === 'offline' ? 'Messages cannot be sent while offline.' : page.connection() === 'signedOut' ? 'Signed out.' : 'Connecting to the server…'));
  /** Draws the composer from the shown work item's state. */
  const draw = (): void => {
    const state = page.state();
    const { workItemId, text: typed, live, sending, sent } = slice.get();
    // The draft's composer types the new conversation's first message; the mic stays with the sessions.
    const full = talks() || (state.connected && newSession.shown());

    host.hidden = state.scope === null;
    host.classList.toggle('sending', sending || newSession.sending());
    host.classList.toggle('live-showing', live !== '');
    mount(
      host,
      <Composer
        view={{
          chip: page.cards.chip(),
          sent,
          menu: list.shown(),
          files: shownFiles(),
          text: typed,
          live,
          placeholder: placeholder(state, full),
          disabled: !full,
          readOnly: sending || newSession.sending(),
          attach: talks(),
          send: canSend(),
          meter: meter.meter(talks(), (error) => refuse(workItemId, error)),
          mic: talks() && dictation.supported ? { state: slice.get().dictation, start: startDictation, stop: () => dictation.stop() } : null,
          box,
          meterHost,
        }}
        actions={actions}
      />,
    );
  };
  /** Attaches files picked, pasted or dropped to the shown work item. */
  const attach = (picked: readonly File[]): void => {
    const state = page.state();

    if (!canAttach() || picked.length === 0) {
      return;
    }

    const refused = files.add(shown()!, state.key!, state.scope!.scopeGen, picked);

    if (refused.length > 0) {
      showError(refused.join(' '));
    }

    draw();
  };
  /** A message sent from another tab leaves that tab shown, with a short line that it went. */
  const confirmSent = (): void => {
    clearTimeout(sentTimer);

    // Where the tabs fold into the conversation's, the composer hides off the Chat tab, so the toast says it there.
    if (page.offConversation()) {
      set({ sent: false });
      showToast(SENT, 'info');
      return;
    }

    // The maximized column shows a tab over the conversation, with the composer below it while the mic is on.
    set({ sent: !page.homeShown() });

    if (slice.get().sent) {
      sentTimer = setTimeout(() => set({ sent: false }), SENT_NOTE_MS);
    }
  };
  /** Puts a message's text that was not sent back in its own work item's draft, below what is there, with why; dictated text keeps the draft dictated. */
  const giveBack = (workItemId: number | null, message: string, error: string, dictated = false): void => {
    const below = (draft: string): string => (message === '' ? draft : draft.trim() === '' ? message : `${draft.replace(/\n+$/, '')}\n\n${message}`);
    const { workItemId: current, sending } = slice.get();

    if (workItemId === null || workItemId === current) {
      if (sending) {
        set({ held: [...slice.get().held, { text: message, error, workItemId, dictated }] });
        return;
      }

      if (dictated && message !== '' && current !== null) {
        keepDictated(current, true);
      }

      const typed = below(text());

      editing.changed(typed);
      list.close();
      showError(error);
      set({ text: typed });
      keep();
      return;
    }

    const draft = below(draftOf(workItemId));

    if (draft !== '') {
      keepDraft(workItemId, draft);
    }

    if (dictated && message !== '') {
      keepDictated(workItemId, true);
    }

    set({ errors: withError(workItemId, error) });
  };
  const submit = async (): Promise<void> => {
    const state = page.state();

    if (newSession.shown()) {
      const from = shown();

      // The box takes the work item's own draft once the draft went, while the composer still shows its work item and no other draft.
      if ((await newSession.send(text())) && shown() === from && !newSession.shown()) {
        restoreBox();
      }

      return;
    }

    if (!canSend() || state.scope === null || state.session === null) {
      return;
    }

    // Attached files go as mentions after the text.
    const attached = shownFiles().slice();
    const typed = text();
    const mentions = attached.flatMap((one) => mentionOf(one.path!.replaceAll('\\', '/')) ?? []);
    const message = mentions.length === 0 ? typed : typed.trim() === '' ? mentions.join(' ') : `${typed.replace(/\s+$/, '')} ${mentions.join(' ')}`;
    const command = editing.asCommand(message);
    const from = shown();

    // Words heard after Send are not part of the message.
    dictation.abort();
    // A list open or asked for belongs to the text being sent.
    list.close();
    // The conversation follows the composer's sends to its end.
    set({ sending: true });

    // A draft with dictated words goes as dictated (architecture.md § Dictation).
    const dictated = from !== null && isDictated(from);
    const answer = await sends.send(from, () => page.state().scope?.scopeGen ?? -1, { sessionId: state.session.id, launch: state.session.launch }, message, command, dictated);

    set({ sending: false });

    if ('taken' in answer) {
      if (from !== null) {
        keepDictated(from, false);
      }

      if (from === shown()) {
        set({ text: '' });
        editing.changed('');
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
      if (from === shown()) {
        showError(answer.refused);
      } else {
        giveBack(from, typed, answer.refused, dictated);
      }
    } else if (from === shown()) {
      showError(answer.failed);
    } else {
      giveBack(from, '', answer.failed);
    }

    const held = slice.get().held;

    set({ held: [] });

    for (const one of held) {
      giveBack(one.workItemId, one.text, one.error, one.dictated);
    }

    editing.changed(text());
    draw();
  };
  /** The mic starts dictation; not while a message is on its way, whose box empties once it is taken. */
  const startDictation = (): void => {
    if (slice.get().sending) {
      return;
    }

    showError(null);
    dictation.start();
  };
  /** Puts an option of the list in the box, before the list closes, so drawing it keeps the caret after a mention; the focus stays in the box. */
  const put = (chosen: Chosen, element: HTMLTextAreaElement): void => {
    set({ text: chosen.text });

    if (chosen.end) {
      element.setSelectionRange(element.value.length, element.value.length);
    }

    list.close();
    element.focus();
    keep();
  };
  const actions: ComposerActions = {
    input: (element) => {
      editing.changed(element.value);
      set({ text: element.value });
      keep();
      void follow();

      // A box emptied holds no dictated words any more.
      if (element.value === '' && shown() !== null) {
        keepDictated(shown()!, false);
      }
    },
    key: (event, element) => {
      // Keys an input method composes with are its own: they neither pick from the list nor send. Some browsers mark its Enter only with key code 229.
      if (event.isComposing || event.keyCode === 229) {
        return;
      }

      const used = list.key(event, element);

      if (typeof used === 'object') {
        put(used, element);
      }

      if (used !== false) {
        return;
      }

      // Up and Down at the box's first and last lines walk the session's earlier messages, and give the draft back after the newest.
      // A recalled `/name` goes escaped; the draft given back after the newest keeps the command chosen in it.
      if ((event.key === 'ArrowUp' && !element.value.slice(0, element.selectionStart).includes('\n')) || (event.key === 'ArrowDown' && editing.walking && !element.value.slice(element.selectionEnd).includes('\n'))) {
        const recalled = editing.recall(event.key === 'ArrowUp', element.value, sentTexts(page.state().items));

        if (recalled === null) {
          return;
        }

        event.preventDefault();
        set({ text: recalled });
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
    choose: (index) => {
      const chosen = box.current === null ? null : list.choose(index, box.current);

      if (chosen !== null) {
        put(chosen, box.current!);
      }
    },
    send: () => void submit(),
    pick: (picker) => {
      if (canAttach()) {
        picker.click();
      }
    },
    attach,
    // A chip's remove button drops its file and ends its upload.
    remove: (id) => {
      if (shown() === null || !files.remove(shown()!, id)) {
        return;
      }

      draw();
      box.current?.focus();
    },
    slash: () => {
      if (text() === '' && box.current?.disabled === false && !newSession.shown()) {
        editing.changed('/');
        set({ text: '/' });
        box.current.focus();
        box.current.setSelectionRange(1, 1);
        void follow();
      }
    },
  };

  // The composer draws again on each change of its state, and of its list's, its meter's and New session in this work item…'s draft.
  for (const one of [slice, list, meter, newSession, files, page.cards]) one.subscribe(() => draw());
  fileDrop(
    host,
    canAttach,
    // Files dropped on another tab, where the tabs fold and the composer hides, show the Chat tab, so their chips show.
    (picked) => {
      if (page.offConversation() && canAttach()) {
        page.showHome();
      }

      attach(picked);
    },
    signal,
  );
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
    /** The composer's state and its changes: the conversation follows the live words and the sends, and the page shows the composer on every tab while dictation is on. */
    get: (): ComposerState => slice.get(),
    subscribe: slice.subscribe,
    /** New session in this work item…'s draft, which the page's header and Chat tab show in place of the current session. */
    newDraft: { subscribe: newSession.subscribe, drafting: newSession.drafting },
    /** The composer follows the selected work item: its own draft, enabled only for a session it can talk to. */
    update(): void {
      const id = page.state().scope?.workItemId ?? null;

      if (id !== shown()) {
        if (id !== null) files.load(id);
        // Set first: stopping dictation draws the page, which updates the composer again.
        set({ workItemId: id });
        // Dictation belongs to the work item it was started in; New session in this work item…'s draft to the work item it was chosen in.
        dictation.abort();

        const restored = newSession.follow(id, text);
        const error = id === null ? null : (slice.get().errors.get(id) ?? null);

        set({ text: restored ?? (id === null ? '' : draftOf(id)), ...(id === null ? {} : { errors: withError(id, null) }) });
        editing.reset();
        showError(error);
        list.close();
        meter.reset();
      }

      // Dictation stops when the session can no longer take a message.
      if (!talks()) {
        dictation.abort();
      }

      meter.follow(talks());
      draw();
    },
    draw,
    /** Whether dictation is on, which shows the composer on every tab. */
    dictating: (): boolean => slice.get().dictation !== 'off',
    /** Stops dictation at once, adding nothing more, as when the page leaves the conversation. */
    stopDictation: (): void => dictation.abort(),
    /** A quote of lines joins the end of the message being written, after a blank line, and the box takes the focus. */
    quote(lines: string): void {
      const typed = text().trim() === '' ? lines : `${text().replace(/\s+$/, '')}\n\n${lines}`;

      editing.changed(typed);
      set({ text: typed });
      box.current?.setSelectionRange(typed.length, typed.length);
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
      const workItemId = page.state().scope?.workItemId ?? null;

      if (workItemId === null) {
        return;
      }

      keep();
      set({ text: '' });
      newSession.start(workItemId, text);
      editing.reset();
      list.close();
      showError(null);
      box.current?.focus();
    },
    /** The note above the composer while New session in this work item…'s draft shows, with its provider switch and Cancel; null without one. */
    draftNote(): VNode | null {
      const draft = newSession.get();

      return draft === null || !newSession.shown() ? null : (
        <DraftNote
          draft={draft}
          provider={(id) => {
            newSession.provider(id, text());
            box.current?.focus();
          }}
          cancel={() => {
            if (newSession.leave()) {
              restoreBox();
            }
          }}
        />
      );
    },
    /** The page chose another work item or session: New session in this work item…'s draft goes unsent, and the list closes. */
    leave(): void {
      if (newSession.leave()) {
        restoreBox();
      }

      list.close();
    },
    close(): void {
      clearTimeout(sentTimer);
      dictation.abort();
    },
  };
}

export type ComposerFeature = ReturnType<typeof composerFeature>;
