// The composer of the shown work item: what its box holds and what each of its controls does. The `composer`
// slice holds the work item whose draft the box holds, its text, the live words, whether a message is on its way and what was not sent; only
// this module writes it. It follows the session shown and the connection from their slices, and draws the composer again on each change of
// them, of its own slice or of its parts' slices. Its parts keep their own work: the kept drafts (drafts.ts), the sends (messageSends.ts), the
// attached files (attachments.tsx) and files dropped on the page (fileDrop.ts), dictation (dictation.ts), the `@` and `/` list
// (composerList.ts), the context meter's menu (contextMenu.ts) and New session in this work item…'s draft (newSessionDraft.ts).
import { createRef } from 'preact';
import type { VNode } from 'preact';
import { useLayoutEffect } from 'preact/hooks';
import type { MessageView } from '@volant/shared/routes/conversationRoutes';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import { mount } from '../shell/island.js';
import type { PageLayoutSlice } from '../shell/pageLayout.js';
import type { SelectionSlice } from '../shell/selection.js';
import type { Store } from '../shell/store.js';
import { clearToast, showToast } from '../shell/toast.js';
import type { Pool } from '../tabs/linksFeature.js';
import type { TabCommands } from '../tabs/tabCommands.js';
import { attachments } from './attachments.js';
import type { Attached } from './attachments.js';
import type { CardLinks } from './cardLinks.js';
import { Composer, DraftNote } from './composer.js';
import type { ComposerActions } from './composer.js';
import { composerInput, mentionOf } from './composerInput.js';
import { composerList } from './composerList.js';
import type { Chosen } from './composerList.js';
import type { ComposerServer } from './composerServer.js';
import { contextMenu } from './contextMenu.js';
import { Dictation, HIDDEN_STOP, SESSION_STOP, speechRecognition } from './dictation.js';
import { draftOf, isDictated, keepDictated, keepDraft } from './drafts.js';
import { fileDrop } from './fileDrop.js';
import { messageSends } from './messageSends.js';
import { newSessionDraft } from './newSessionDraft.js';
import { quietVoice } from './pageVoice.js';
import type { PageVoice, PressEnd } from './pageVoice.js';
import type { SessionSlice } from './sessionSlice.js';
import { appendWords, joinWords } from './voiceControls.js';
import type { MicState } from './voiceControls.js';

/** How long the composer says a message sent from the History or Artifacts tab went. */
export const SENT_NOTE_MS = 4_000;
const SENT = 'Sent. Its reply shows on the Chat tab.';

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

/** What the composer is given from outside the page's state. */
export interface ComposerPorts {
  readonly store: Store;
  /** The composer's host. */
  readonly host: HTMLElement;
  readonly server: ComposerServer;
  /** Ends its listeners, dictation and its timer with the page. */
  readonly signal: AbortSignal;
  /** The page's mics, one listening at a time, and the log of their ends; a group of its own with no log where left out. */
  readonly voice?: PageVoice;
}

/**
 * The owners of the page's state the composer follows: the session shown, with its scope; the connection;
 * the page's choice of a work item or session, which New session in this work item… and the `@` list consult, and the work item being opened,
 * which keeps its composer's place; the layout, whose phone list leaves the conversation; the tab choice, for where a send or a drop shows; the
 * question cards' chip, which the composer draws; and, built after it, the pool ticket shown, which has no conversation.
 */
export interface ComposerOwners {
  readonly session: Pick<SessionSlice, 'scope' | 'session' | 'subscribe'>;
  readonly connection: Pick<ConnectionSlice, 'connected' | 'key' | 'state' | 'check' | 'subscribe'>;
  readonly selection: Pick<SelectionSlice, 'choice' | 'latest' | 'followCurrent' | 'wanted' | 'placeholder' | 'subscribe'>;
  readonly layout: Pick<PageLayoutSlice, 'listing' | 'subscribe'>;
  readonly tabs: Pick<TabCommands, 'homeShown' | 'homeChosen' | 'showHome'>;
  readonly cards: Pick<CardLinks, 'chip' | 'subscribe'>;
  readonly parts: () => { readonly links: { readonly pool: Pick<Pool, 'row'> } };
}

/** Adds the composer's slices to the store and draws it into its host. */
export function composerFeature(
  { store, host, server, signal, voice = quietVoice() }: ComposerPorts,
  { session, connection, selection, layout, tabs, cards, parts }: ComposerOwners,
) {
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
  const files = attachments(store, server.requests, connection, refuse);
  const shownFiles = (): readonly Attached[] => (shown() === null ? [] : files.of(shown()!));
  const newSession = newSessionDraft(store, server, session, connection, selection);
  /** Puts the work item's own draft back in the box once New session in this work item…'s draft left. */
  const restoreBox = (): void => {
    set({ text: shown() === null ? '' : draftOf(shown()!) });
    editing.reset();
    showError(null);
  };
  /** Whether the session shown takes messages, whether or not the page is connected now; New session in this work item…'s draft has no session yet. */
  const takesWords = (): boolean => session.session()?.conversation === 'full' && !newSession.shown();
  /** Whether the session shown takes a message from the box now. */
  const talks = (): boolean => connection.connected() && takesWords();
  const list = composerList(store, server, session, connection, selection, editing);
  const meter = contextMenu(store, server, session, connection, meterHost, signal);
  /** The `@` picker and the `/` list follow the text before the caret. */
  const follow = (): Promise<void> => list.follow(text(), box.current?.selectionStart ?? text().length, newSession.shown());
  // Dictation into the box with the browser's speech recognition; while it is on, the composer shows on every tab, so you see that it is on.
  const dictation = new Dictation(speechRecognition(window), {
    lang: () => navigator.language,
    interim: (words) => set({ live: words }),
    final: (words) => {
      const element = box.current;
      const workItemId = shown();

      if (workItemId === null) {
        return;
      }

      // Heard words join the end of the box, and the caret and selection stay where they were; with no box drawn, the end of its text.
      const typed = element === null ? joinWords(text(), words) : appendWords(element, words);

      keepDictated(workItemId, true);
      // The box's text first, so drawing it keeps the words and the selection; an open list was for the text before the words.
      set({ text: typed });
      editing.changed(typed);
      list.close();
      keep();
    },
    state: () => slice.get().dictation,
    set: (mic) => mic !== slice.get().dictation && set({ dictation: mic }),
    failed: (error) => showError(error),
    unheard: (message) => showError(message),
    ended: (end) => {
      const hold = holding;

      // The browser ending dictation leaves the hold held, so its cancel still puts the box back.
      if (end.cause !== 'browser-end') {
        holding = null;
      }

      voice.report(hold === null ? 'composer' : 'hold', end, hold?.press);
      hold?.ended(end.cause);
    },
  });
  /**
   * A hold-to-talk dictating into the box (`holdDictate`), until the hold ends: what it is told of the end of its dictation, or of a Send that
   * took its words, the box before it, which its cancel puts back, and the press that ends it, for the log.
   */
  let holding: { ended(cause: string): void; before: { text: string; dictated: boolean }; press?: PressEnd | undefined } | null = null;
  /** Ends dictation at once, its words still being heard added to the box, as when another of the page's mics starts. */
  const finishMine = (): void => dictation.finish('other-mic');

  signal.addEventListener('abort', voice.mics.join(finishMine));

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
  const canAttach = (): boolean => shown() !== null && connection.key() !== null && session.scope() !== null && connection.connected() && session.session()?.conversation === 'full';
  // New session in this work item…'s draft sends its text alone, with no session yet to take files or commands. Dictated words that may still
  // change go with the text, as they are when Send is pressed.
  const canSend = (): boolean =>
    connection.connected() &&
    !slice.get().sending &&
    (newSession.shown()
      ? !newSession.sending() && newSession.modelReady() && text().trim() !== ''
      : session.session()?.conversation === 'full' && !shownFiles().some((one) => one.path === null) && (text().trim() !== '' || slice.get().live.trim() !== '' || shownFiles().length > 0));
  /** The box's placeholder: what it types, or why it cannot send. */
  const placeholder = (full: boolean): string => {
    const shownSession = session.session();

    return newSession.shown()
      ? 'First message of the new session…'
      : full
        ? 'Message…'
        : session.scope()?.earlier === true
          ? 'Switch to the current session to send a message.'
          : shownSession?.state === 'ended' && shownSession.conversation !== 'none'
            ? 'Resume the session to send a message.'
            : (shownSession?.reason ??
              (connection.connected() ? 'No session has started yet.' : connection.state() === 'offline' ? 'Messages cannot be sent while offline.' : connection.state() === 'signedOut' ? 'Signed out.' : 'Connecting to the server…'));
  };
  /** Draws the composer from the shown work item's state. */
  const draw = (): void => {
    const { workItemId, text: typed, live, sending, sent } = slice.get();
    // The draft's composer types the new conversation's first message; the mic stays with the sessions.
    // Dictation on goes on while the page is offline, since its words go into the box; Send waits for the connection.
    const dictating = slice.get().dictation !== 'off' || live !== '';
    const full = talks() || (connection.connected() && newSession.shown()) || (dictating && takesWords());

    host.hidden = session.scope() === null;
    host.classList.toggle('sending', sending || newSession.sending());
    host.classList.toggle('live-showing', live !== '');
    mount(
      host,
      <Composer
        view={{
          chip: cards.chip(),
          sent,
          menu: list.shown(),
          files: shownFiles(),
          text: typed,
          live,
          placeholder: placeholder(full),
          disabled: !full,
          readOnly: sending || newSession.sending(),
          attach: talks(),
          send: canSend(),
          meter: meter.meter(talks(), (error) => refuse(workItemId, error)),
          mic: (talks() || (dictating && takesWords())) && dictation.supported ? { state: slice.get().dictation, start: startDictation, stop: () => dictation.stop() } : null,
          box,
          meterHost,
        }}
        actions={actions}
      />,
    );
  };
  /** Attaches files picked, pasted or dropped to the shown work item. */
  const attach = (picked: readonly File[]): void => {
    if (!canAttach() || picked.length === 0) {
      return;
    }

    const refused = files.add(shown()!, connection.key()!, session.scope()!.scopeGen, picked);

    if (refused.length > 0) {
      showError(refused.join(' '));
    }

    draw();
  };
  /**
   * Whether no conversation shows, so neither does the composer: a pool ticket, or another tab where the tabs fold into the conversation's
   * while dictation is off; a work item being opened opens on the Chat tab there, so its composer keeps its place meanwhile.
   */
  const hidden = (): boolean =>
    parts().links.pool.row() !== null || (session.scope() !== null && selection.placeholder() === null && !tabs.homeChosen() && slice.get().dictation === 'off');
  /** A message sent from another tab leaves that tab shown, with a short line that it went. */
  const confirmSent = (): void => {
    clearTimeout(sentTimer);

    // Where the tabs fold into the conversation's, the composer hides off the Chat tab, so the toast says it there.
    if (hidden()) {
      set({ sent: false });
      showToast(SENT, 'info');
      return;
    }

    // The maximized column shows a tab over the conversation, with the composer below it while the mic is on.
    set({ sent: !tabs.homeShown() });

    if (slice.get().sent) {
      sentTimer = setTimeout(() => set({ sent: false }), SENT_NOTE_MS);
    }
  };
  /** The work item of the message on its way from the box, null with none. */
  let sendingFrom: number | null = null;
  /**
   * Puts a message's text that was not sent back in its own work item's draft, below what is there, with why; dictated text keeps the draft
   * dictated. While a message of the work item is on its way, the text waits for its answer, which empties the draft once taken; New session in
   * this work item…'s draft keeps its own text, so the work item's own draft takes it.
   */
  const giveBack = (workItemId: number | null, message: string, error: string, dictated = false): void => {
    const below = (draft: string): string => (message === '' ? draft : draft.trim() === '' ? message : `${draft.replace(/\n+$/, '')}\n\n${message}`);
    const { workItemId: current, sending } = slice.get();

    if (sending && (workItemId === null || workItemId === current || workItemId === sendingFrom)) {
      set({ held: [...slice.get().held, { text: message, error, workItemId, dictated }] });
      return;
    }

    if (workItemId === null || (workItemId === current && !newSession.shown())) {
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

    if (workItemId === current) {
      showError(error);
    } else {
      set({ errors: withError(workItemId, error) });
    }
  };
  const submit = async (): Promise<void> => {
    if (newSession.shown()) {
      const from = shown();

      // The box takes the work item's own draft once the draft went, while the composer still shows its work item and no other draft.
      if ((await newSession.send(text())) && shown() === from && !newSession.shown()) {
        restoreBox();
      }

      return;
    }

    const current = session.session();

    if (!canSend() || session.scope() === null || current === null) {
      return;
    }

    // Dictation stops, and the words still being heard join the box as they are, so they go with the message and stay in the box if it is not
    // sent; words heard after Send are not part of it.
    const hold = holding;

    dictation.finish('send');

    // A hold whose dictation the browser already ended is told the box was sent, too.
    if (hold !== null && holding === hold) {
      holding = null;
      hold.ended('send');
    }

    // Attached files go as mentions after the text.
    const attached = shownFiles().slice();
    const typed = text();
    const mentions = attached.flatMap((one) => mentionOf(one.path!.replaceAll('\\', '/')) ?? []);
    const message = mentions.length === 0 ? typed : typed.trim() === '' ? mentions.join(' ') : `${typed.replace(/\s+$/, '')} ${mentions.join(' ')}`;
    const command = editing.asCommand(message);
    const from = shown();

    // A list open or asked for belongs to the text being sent.
    list.close();
    // The conversation follows the composer's sends to its end.
    sendingFrom = from;
    set({ sending: true });

    // A draft with dictated words goes as dictated.
    const dictated = from !== null && isDictated(from);
    const answer = await sends.send(from, () => session.scope()?.scopeGen ?? -1, { sessionId: current.id, launch: current.launch }, message, command, dictated);

    sendingFrom = null;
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

    // One recognition at a time: the page's other mics stop first, their words kept.
    voice.mics.claim(finishMine);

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

  /** The composer follows the work item shown: its own draft, enabled only for a session it can talk to. */
  const followShown = (): void => {
    const id = session.scope()?.workItemId ?? null;

    if (id !== shown()) {
      // Dictation belongs to the work item it was started in, whose draft takes its words still being heard.
      dictation.finish('work-item');
      if (id !== null) files.load(id);
      // Set first: following New session in this work item…'s draft comes back here, and New session in this work item…'s draft belongs to the
      // work item it was chosen in.
      set({ workItemId: id });

      const restored = newSession.follow(id, text);
      const error = id === null ? null : (slice.get().errors.get(id) ?? null);

      set({ text: restored ?? (id === null ? '' : draftOf(id)), ...(id === null ? {} : { errors: withError(id, null) }) });
      editing.reset();
      showError(error);
      list.close();
      meter.reset();
    }

    // Dictation stops, with why, when the session can no longer take a message; not while the page is offline, since its words go into the box.
    if (!takesWords()) {
      dictation.finish('no-messages', SESSION_STOP);
    }

    meter.follow(talks());
    draw();
  };

  // The composer follows each change of the scope or session shown, of the connection and of New session in this work item…'s draft; the
  // messages and replies a stream adds change nothing it draws, so a burst of them draws it no more than the page's frame does. It draws again
  // on each change of its state, its list's, its meter's, its files' and the questions chip's.
  session.subscribe((next, before) => (next.scope !== before.scope || next.session !== before.session) && followShown());
  for (const one of [connection, newSession]) one.subscribe(() => followShown());
  // The draft's model decides whether Send can go.
  for (const one of [slice, list, meter, files, cards, newSession]) one.subscribe(() => draw());
  // Leaving the conversation for the phone's list (Back, a swipe right or the browser's back) leaves the work item, so dictation stops, its words
  // kept, unless its Stop already turned the mic off and the last words are still to come.
  let listing = layout.listing();
  const followListing = (): void => {
    const was = listing;

    listing = layout.listing();
    if (listing && !was && slice.get().dictation !== 'off') dictation.finish('list');
  };

  for (const one of [layout, selection]) one.subscribe(followListing);
  /**
   * In the page's tree, after the root's classes that show the composer or hide it (shell.css) are set: a box drawn while hidden measured no
   * height, so it is drawn again once it shows, and a box hidden gives up the focus.
   */
  const Shows = (): null => {
    const off = hidden();
    const shows = !layout.listing() && !off;

    useLayoutEffect(() => {
      if (shows) draw();
    }, [shows]);
    useLayoutEffect(() => {
      if (off && host.contains(document.activeElement)) (document.activeElement as HTMLElement).blur();
    }, [off]);
    return null;
  };
  fileDrop(
    host,
    canAttach,
    // Files dropped on another tab, where the tabs fold and the composer hides, show the Chat tab, so their chips show.
    (picked) => {
      if (hidden() && canAttach()) {
        tabs.showHome();
      }

      attach(picked);
    },
    signal,
  );
  // The keyboard opening or the phone turning changes the box's tallest.
  (typeof visualViewport === 'object' && visualViewport !== null ? visualViewport : window).addEventListener('resize', () => draw(), { signal });
  // Dictation stops, with why, when the page is hidden, as when you switch apps.
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && dictation.finish('hidden', HIDDEN_STOP), { signal });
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
  signal.addEventListener('abort', () => {
    clearTimeout(sentTimer);
    dictation.abort('closed');
  });
  followShown();

  return {
    // ---- Selectors ----
    /** The composer's state and its changes: the conversation follows the live words and the sends, and the page shows the composer on every tab while dictation is on. */
    get: (): ComposerState => slice.get(),
    subscribe: slice.subscribe,
    /** New session in this work item…'s draft, which the page's header and Chat tab show in place of the current session. */
    newDraft: { subscribe: newSession.subscribe, drafting: newSession.drafting },
    /** Whether dictation is on, which shows the composer on every tab. */
    dictating: (): boolean => slice.get().dictation !== 'off',
    /** The page's mics, one listening at a time, and the log of their ends, which the other mics share. */
    voice,
    /**
     * Hold-to-talk dictates into the box, as the mic does: false when the box cannot take dictation now, as while a message is on its way.
     * `ended` hears how its dictation ended.
     */
    holdDictate(ended: (cause: string) => void): boolean {
      const workItemId = shown();

      if (workItemId === null || slice.get().sending || slice.get().dictation !== 'off' || slice.get().live !== '' || !dictation.supported) {
        return false;
      }

      const before = { text: text(), dictated: isDictated(workItemId) };

      startDictation();

      if (slice.get().dictation === 'off') {
        return false;
      }

      holding = { ended, before };
      return true;
    },
    /** The hold was released: the whole box is sent as Send sends it, the live words as they are; with nothing to send, dictation stops. */
    async holdSend(): Promise<void> {
      if (canSend()) {
        await submit();
      } else {
        dictation.finish('release');
      }

      holding = null;
    },
    /** The hold was cancelled by `press`: its words go and the box is as it was before it. */
    holdCancel(press?: PressEnd): void {
      const hold = holding;
      const workItemId = shown();

      if (hold === null) {
        return;
      }

      hold.press = press;
      dictation.abort('cancel');
      holding = null;

      if (workItemId !== null) {
        keepDictated(workItemId, hold.before.dictated);
      }

      editing.changed(hold.before.text);
      set({ text: hold.before.text });
      keep();
    },
    /** The hold ended before its release, as by `press`: dictation stops, its words kept in the box, saying why with `said`. */
    holdFinish(cause: string, said: string | null, press?: PressEnd): void {
      if (holding === null) {
        return;
      }

      holding.press = press;

      // After the browser ended its dictation, only `said` is left to say.
      if (slice.get().dictation === 'off') {
        holding = null;

        if (said !== null) {
          showError(said);
        }
      } else {
        dictation.finish(cause, said);
      }
    },
    /** Whether the session shown takes a message: Send's condition, which the hold-to-talk button shares. */
    talks,
    hidden,
    Shows,
    /**
     * The note above the composer while New session in this work item…'s draft shows, with its provider switch, Model list and Cancel; null without one. The
     * page draws it, since the ended or earlier session's note shares its place.
     */
    draftNote(): VNode | null {
      const draft = newSession.get();

      return draft === null || !newSession.shown() ? null : (
        <DraftNote
          draft={draft}
          provider={(id) => {
            newSession.provider(id, text());
            box.current?.focus();
          }}
          model={(model) => newSession.model(model, text())}
          otherModel={(name) => newSession.otherModel(name, text())}
          cancel={() => {
            if (newSession.leave()) {
              restoreBox();
            }
          }}
        />
      );
    },

    // ---- Commands ----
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
    /**
     * Sends dictated words alone to a work item's current session, through Send's path, while the composer still shows that work item and
     * session and it takes a message; the box and its draft stay as they are. Words not sent go back below the draft, with why.
     */
    async sendWords(workItemId: number, sessionId: string, words: string): Promise<void> {
      const current = session.session();

      if (words.trim() === '' || shown() !== workItemId || current?.id !== sessionId || !talks()) {
        return;
      }

      const answer = await sends.send(workItemId, () => session.scope()?.scopeGen ?? -1, { sessionId: current.id, launch: current.launch }, words, false, true);

      if ('taken' in answer) {
        if (workItemId === shown()) {
          confirmSent();
        }
      } else {
        giveBack(workItemId, words, 'refused' in answer ? answer.refused : answer.failed, true);
      }
    },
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
      const workItemId = session.scope()?.workItemId ?? null;

      if (workItemId === null) {
        return;
      }

      // The words still being heard go to the work item's own draft.
      dictation.finish('new-session');
      keep();
      set({ text: '' });
      newSession.start(workItemId, text);
      editing.reset();
      list.close();
      showError(null);
      box.current?.focus();
    },
    /** The page chose another work item or session: New session in this work item…'s draft goes unsent, and the list closes. */
    leave(): void {
      if (newSession.leave()) {
        restoreBox();
      }

      list.close();
    },
  };
}

export type ComposerFeature = ReturnType<typeof composerFeature>;
