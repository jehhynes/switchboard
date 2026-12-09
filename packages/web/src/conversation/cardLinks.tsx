// Going to a question card (PRD R103): the chip over the composer while open questions are out of view, held in the questions chip slice, which
// only this module writes, and reaching the card a link or a row's waiting questions go to, reading earlier pages of the conversation while the
// page does not hold its reply, and to the message that answered one.
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import { useAfterDraw } from '../shell/frame.js';
import type { Store } from '../shell/store.js';
import { showToast } from '../shell/toast.js';
import type { TabCommands } from '../tabs/tabCommands.js';
import type { EarlierItems } from './earlierItems.js';
import type { SessionSlice } from './sessionSlice.js';

/** How long a press on a row's waiting questions waits for its work item's card to be drawn before it leaves the conversation where it opened. */
const CARD_WAIT_MS = 5_000;
/** At most this many earlier pages of the conversation are read to reach that card. */
const CARD_PAGES_MAX = 20;

/** The chip over the composer while the newest card that can be answered is not in view: how many questions wait; a click goes to the oldest. */
export function QuestionsChip({ count, hidden, go }: { count: number; hidden: boolean; go(): void }) {
  return (
    <button class="question-waiting" type="button" title="Go to the questions" hidden={hidden} onClick={go}>
      {count === 0 ? null : (
        <>
          <span class="codicon codicon-question" aria-hidden="true"></span>
          {`${count} question${count === 1 ? '' : 's'} waiting`}
        </>
      )}
    </button>
  );
}

/** The chip over the composer: how many questions wait, the card it goes to, and whether it hides. */
interface Chip {
  readonly count: number;
  readonly key: string | null;
  readonly hidden: boolean;
}

/** A card wanted, until it shows or `until` passes; `pages` read to reach it, `reading` while one is read, `selected` once its work item is. */
interface Wanted {
  workItemId: number;
  until: number;
  pages: number;
  reading: boolean;
  selected: boolean;
  card?: string;
}

const cardNamed = (key: string, selector = '.question-card'): HTMLElement | null =>
  [...document.querySelectorAll<HTMLElement>(selector)].find((card) => card.dataset['cardKey'] === key) ?? null;

/** Whether enough of an element shows in its scrolling area to be seen: all of it, or 40 px of a taller one. */
function inView(element: HTMLElement, area: HTMLElement): boolean {
  const box = element.getBoundingClientRect();
  const shown = area.getBoundingClientRect();

  return box.height > 0 && Math.min(box.bottom, shown.bottom) - Math.max(box.top, shown.top) >= Math.min(box.height, 40);
}

/** How long a card or a message an answer links to stays highlighted. */
const FLASH_MS = 1_600;

/** Highlights a card or a message an answer links to for a moment. */
function flash(element: HTMLElement): void {
  element.classList.remove('linked');
  void element.offsetWidth;
  element.classList.add('linked');
  setTimeout(() => element.classList.remove('linked'), FLASH_MS);
}

/**
 * The conversation's links to its question cards and to the messages that answered them, in the conversation's scrolling pane: they read
 * the session shown (session slice) and whether the page is connected, show the conversation's tab through the tab choice, and read earlier items.
 */
export function cardLinks(store: Store, panel: HTMLElement, session: Pick<SessionSlice, 'get'>, connection: Pick<ConnectionSlice, 'connected'>, tabs: Pick<TabCommands, 'homeChosen' | 'showHome'>, earlier: Pick<EarlierItems, 'read'>) {
  const chip = store.own<'questionsChip', Chip>('questionsChip', { count: 0, key: null, hidden: true });
  let wanted: Wanted | null = null;

  /** What a link showed on the conversation's tab, which the page's next draw brings into view (`drawn`). */
  let showing: { find(): HTMLElement | null; focus(): HTMLElement | null } | null = null;
  /** Brings what `find` finds into view, flashed, and focuses what `focus` finds. */
  const bring = (find: () => HTMLElement | null, focus: () => HTMLElement | null): void => {
    const target = find();

    if (target !== null) {
      target.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
      flash(target);
    }

    focus()?.focus({ preventScroll: true });
  };
  /** Shows what `find` finds, on the conversation's tab once drawn when no tab shown holds it, scrolled into view and flashed. */
  const show = (find: () => HTMLElement | null, focus: () => HTMLElement | null = () => null): void => {
    if (find() !== null) {
      bring(find, focus);
      return;
    }

    tabs.showHome();
    showing = { find, focus };
  };
  /** Shows a card a link or the chip found, giving it the focus. */
  const reach = (key: string): void => show(() => cardNamed(key), () => cardNamed(key, '.question-card.qc'));
  /**
   * Shows the card wanted: the oldest open card of the work item whose row's waiting questions were pressed, once its current session's questions
   * have come, or the card a link goes to, reading earlier pages while the page does not hold its reply.
   */
  const showWanted = (): void => {
    // Its selection has not finished, or an earlier page is being read, which refreshes the deadline when it comes.
    if (wanted === null || !wanted.selected || wanted.reading) {
      return;
    }

    if (Date.now() > wanted.until) {
      wanted = null;
      return;
    }

    const state = session.get();
    const scope = state.scope;
    const current = scope?.workItemId === wanted.workItemId && scope.earlier !== true ? state.session : null;
    const key = wanted.card ?? (current != null && state.questions?.sessionId === current.id ? state.questions.oldest : undefined);

    // Its current session, or its questions, have not come yet.
    if (key === undefined) {
      return;
    }

    if (key === null) {
      wanted = null;
      return;
    }

    if (cardNamed(key) !== null) {
      wanted = null;
      reach(key);
      return;
    }

    // The conversation is shown first, then read back a page at a time while the card is older than the items the page holds.
    if (!tabs.homeChosen()) {
      tabs.showHome();
      return;
    }

    // Its reply is held but not drawn yet: the page's next draw, which runs this again, shows it.
    if (state.items.some((item) => `${item.type}:${item.id}` === key)) {
      return;
    }

    const wanting = wanted;

    if (!state.more || wanting.pages >= CARD_PAGES_MAX) {
      wanted = null;
      return;
    }

    wanting.reading = true;
    wanting.pages++;
    void earlier.read().then(
      (read) => read,
      () => false,
    ).then((read) => {
      wanting.reading = false;

      if (wanted !== wanting) {
        return;
      }

      if (!read) {
        wanted = null;
        showToast('Volant Code could not find the reply that asked these questions.');
        return;
      }

      wanting.until = Date.now() + CARD_WAIT_MS;
      showWanted();
    });
  };
  /** Shows a card a link goes to; one whose reply is older than the items the page holds is read back to, as a row's waiting questions are. */
  const goto = (key: string): void => {
    const state = session.get();
    const workItemId = state.scope?.workItemId ?? null;

    if (workItemId !== null && state.more && cardNamed(key) === null) {
      wanted = { workItemId, card: key, until: Date.now() + CARD_WAIT_MS, pages: 0, reading: false, selected: true };
      showWanted();
      return;
    }

    reach(key);
  };

  /**
   * Shows the chip while the newest card that can be answered is not in view, as when the asides after it pushed it up or another tab is
   * shown; it changes only when one of its parts does.
   */
  const showWaiting = (): void => {
    const state = session.get();
    // Every open question of the conversation counts, from the server, which reads back past the items the page holds; the chip goes to the oldest.
    const count = state.questions?.open ?? 0;
    const key = state.questions?.oldest ?? null;
    // Questions the page cannot answer, while the composer could not send, have no chip.
    const shown = key !== null && count > 0 && connection.connected() && state.session?.conversation === 'full';
    const card = shown ? cardNamed(key) : null;
    const before = chip.get();
    const next = shown ? { count, key, hidden: card !== null && inView(card, panel) } : { ...before, hidden: true };

    if (next.count !== before.count || next.key !== before.key || next.hidden !== before.hidden) {
      chip.set(next);
    }
  };

  return {
    goto,
    /** Shows the message that answered a card's question. */
    gotoMessage: (id: string): void => show(() => [...document.querySelectorAll<HTMLElement>('.timeline li.message')].find((one) => one.dataset['id'] === id) ?? null),
    /** The chip's parts, as the composer draws it. */
    chip: () => {
      const { count, hidden, key } = chip.get();

      return { count, hidden, go: () => key !== null && goto(key) };
    },
    /** Runs `listener` after each change of the chip. */
    subscribe: (listener: () => void): (() => void) => chip.subscribe(() => listener()),
    showWaiting,
    /**
     * In the page's tree, while it shows a work item: shows or hides the chip once each draw is done, as the newest card's place may have
     * changed (`useAfterDraw`).
     */
    Waiting: (): null => {
      useAfterDraw(showWaiting);
      return null;
    },
    showWanted,
    /**
     * In the page's tree, while it shows a work item: tries the card wanted again once each draw is done (`useAfterDraw`), whichever tab shows, so a card whose
     * questions come while another tab is chosen still shows the conversation's tab; the conversation then shows the card once it draws it.
     */
    Wanted: (): null => {
      useAfterDraw(showWanted);
      return null;
    },
    /** The page drew: what a link showed on the conversation's tab comes into view. */
    drawn: (): void => {
      const shown = showing;

      showing = null;

      if (shown !== null) bring(shown.find, shown.focus);
    },
    /** A row's waiting questions were pressed: its work item's oldest open card shows within a few seconds of its conversation coming. */
    forRow: (workItemId: number, selection: Promise<unknown>): void => {
      const wanting: Wanted = { workItemId, until: Date.now() + CARD_WAIT_MS, pages: 0, reading: false, selected: false };

      wanted = wanting;
      void selection.then(() => {
        wanting.selected = true;
        wanting.until = Date.now() + CARD_WAIT_MS;
        showWanted();
      });
    },
    /** A new selection drops the card wanted. */
    drop: (): void => {
      wanted = null;
    },
  };
}

export type CardLinks = ReturnType<typeof cardLinks>;
