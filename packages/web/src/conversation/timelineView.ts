// What the Chat tab's timeline draws (timeline.tsx), read from the slices of its owners, and the folds of its replies the operator opened, held in
// the `folds` slice, which only this module writes.
import type { VNode } from 'preact';
import type { Documents } from '../documents/documents.js';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import type { ListSlice } from '../list/listSlice.js';
import type { WebSettingsSlice } from '../settings/webSettings.js';
import { copyText } from '../shell/clipboard.js';
import type { Store } from '../shell/store.js';
import type { ComposerFeature } from './composerFeature.js';
import type { CardDictation } from './cardDictation.js';
import type { CardLinks } from './cardLinks.js';
import type { EarlierItems } from './earlierItems.js';
import type { Interactions } from './interactions.js';
import type { CardActions } from './questionCard.js';
import type { SessionSlice } from './sessionSlice.js';
import { askerOf, renderTimeline } from './timeline.js';
import type { ReplyPlace } from '../files/localLinks.js';
import type { TimelineActions, TimelineData } from './timeline.js';

/** What the timeline is given from outside the page's state. */
export interface TimelinePorts {
  readonly store: Store;
  /** Ends its listener with the page. */
  readonly signal: AbortSignal;
  /** The time the timeline's relative times count from. */
  now(): number;
  /** The conversation's scrolling pane host, which the timeline is drawn in. */
  readonly panel: HTMLElement;
}

/**
 * The owners the timeline reads: the session shown, the connection, the web settings, the list's header (who asks in a terminal), the
 * interactions, the composer's New session in this work item… draft, the documents' artifacts and the cards' mic; its controls act through
 * the interactions, the card links, the earlier items' reader, the composer, the documents and the cards' mic.
 */
export interface TimelineOwners {
  readonly session: Pick<SessionSlice, 'get'>;
  readonly connection: Pick<ConnectionSlice, 'connected' | 'key'>;
  readonly settings: Pick<WebSettingsSlice, 'get'>;
  readonly list: Pick<ListSlice, 'get'>;
  readonly asked: Pick<Interactions, 'get' | 'cards' | 'pressPromptKey' | 'requestValue' | 'answerRequest'>;
  readonly composer: Pick<ComposerFeature, 'giveBack'> & { readonly newDraft: Pick<ComposerFeature['newDraft'], 'drafting'> };
  readonly cards: Pick<CardLinks, 'goto' | 'gotoMessage'>;
  readonly earlier: Pick<EarlierItems, 'read'>;
  readonly documents: Pick<Documents, 'openArtifact' | 'artifacts'>;
  readonly dictation: Pick<CardDictation, 'view' | 'start' | 'stop'>;
}

/** Adds the `folds` slice to the store and draws the timeline in the conversation's pane, which the page's draw gives it. */
export function timelineView(
  { store, signal, now, panel }: TimelinePorts,
  { session, connection, settings, list, asked, composer, cards, earlier, documents, dictation }: TimelineOwners,
) {
  const folds = store.own<'folds', ReadonlySet<string>>('folds', new Set());
  /** While a fold the page already shows open or closed is written: it asks for no draw. */
  let quiet = false;
  const setFold = (names: readonly string[], open: boolean, silent = false): void => {
    const next = new Set(folds.get());

    for (const name of names) {
      if (open) {
        next.add(name);
      } else {
        next.delete(name);
      }
    }

    quiet = silent;

    try {
      folds.set(next);
    } finally {
      quiet = false;
    }
  };

  // A fold opened or closed in the conversation, which the details element already shows.
  panel.addEventListener(
    'toggle',
    (event) => {
      const fold = event.target as HTMLDetailsElement;
      const name = fold.dataset?.['fold'];

      if (name !== undefined && folds.get().has(name) !== fold.open) {
        setFold([name], fold.open, true);
      }
    },
    { capture: true, signal },
  );

  /** Opens a folded reply for good; the reply takes the focus its fade had, rather than leaving it to the page. */
  const openReply = (id: string): void => {
    setFold([`more:${id}`], true);
    [...panel.querySelectorAll<HTMLElement>('li.reply')].find((reply) => reply.dataset['id'] === id)?.focus();
  };
  /** The question cards' controls, with links to another card or to the message that answered one. */
  const cardActions: CardActions = {
    ...asked.cards,
    dictate: (key, slug) => dictation.start(key, slug),
    stopDictation: (key, slug) => dictation.stop(key, slug),
    gotoCard: (key) => cards.goto(key),
    gotoMessage: (id) => cards.gotoMessage(id),
  };
  const timelineActions: TimelineActions = {
    // Back in the composer to read and send again; never sent from here, since the session may have it.
    resend: (message) => composer.giveBack(message.workItemId, message.text, 'Check the terminal first: the session may already have this message.', message.origin === 'voice'),
    copyReply: (reply) => copyText(reply.opening),
    openReply,
    earlier: () => void earlier.read(),
    promptKey: (key) => asked.pressPromptKey(key),
    requestValue: (field, value, redraw) => asked.requestValue(field, value, redraw),
    answerRequest: (requestId, decision) => asked.answerRequest(requestId, decision),
    openArtifact: (path) => documents.openArtifact(path),
  };
  let place: ReplyPlace | null = null;
  /**
   * Where the replies' pictures are read: the page key, and the shown session and its folder, which the server resolves a reply's relative
   * paths against; the same object while they stay, so a scope change that moves none of them draws no reply again.
   */
  const placeOf = (scope: TimelineData['scope']): ReplyPlace | null => {
    const key = connection.key();
    const next = key === null || scope === null ? null : { key, sessionId: scope.sessionId, cwd: scope.cwd ?? scope.folder };

    if (next === null || place === null || next.key !== place.key || next.sessionId !== place.sessionId || next.cwd !== place.cwd) {
      place = next;
    }

    return place;
  };
  /** What the timeline draws now. */
  const data = (): TimelineData => {
    const shown = session.get();
    const asking = asked.get();
    const { foldReplyDetails, messageTimes } = settings.get();

    return {
      scope: shown.scope,
      session: shown.session,
      items: shown.items,
      more: shown.more,
      questions: shown.questions,
      artifacts: documents.artifacts(),
      connected: connection.connected(),
      foldReplyDetails,
      messageTimes,
      asker: askerOf(list.get().header, shown.session),
      drafting: composer.newDraft.drafting(shown.scope?.workItemId ?? null),
      prompt: asking.prompt,
      cards: asking.cards,
      requestValues: asking.requestValues,
      dictation: dictation.view(),
      open: folds.get(),
      place: placeOf(shown.scope),
      now: now(),
    };
  };

  return {
    // ---- Selectors ----
    data,
    /** The timeline as it draws now, with its controls. */
    tree: (): VNode => renderTimeline(data(), timelineActions, cardActions),
    /** Runs `listener` after each change of the folds the page has to draw; a fold the operator toggled, which it already shows, runs none. */
    subscribe: (listener: () => void): (() => void) => folds.subscribe(() => quiet || listener()),

    // ---- Commands ----
    /** Opens folds for good, by name, as a reply's rest (`more:<reply ID>`). */
    open: (names: readonly string[]): void => setFold(names, true),
    openReply,
  };
}

export type TimelineView = ReturnType<typeof timelineView>;
