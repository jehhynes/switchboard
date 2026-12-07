// Going to a question card (PRD R103): the chip over the composer while open questions are out of view, held in the questions chip slice, which
// only this module writes, and reaching the card a link or a row's waiting questions go to, reading earlier pages of the conversation while the
// page does not hold its reply.
import type { PageState } from '../shell/pageState.js';
import type { Store } from '../shell/store.js';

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

export interface CardLinksInputs {
  page(): PageState;
  /** The conversation's scrolling pane. */
  readonly panel: HTMLElement;
  /** Whether the conversation's tab shows, and shows it as the operator's choice. */
  homeShown(): boolean;
  showHome(): void;
  /** Shows what `find` finds, on the conversation's tab when no tab shown holds it, scrolled into view and flashed. */
  show(find: () => HTMLElement | null): void;
  /** Reads the page of items before the oldest the page holds; false when it could not. */
  earlier(): Promise<boolean>;
  showError(text: string): void;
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

/** The conversation's links to its question cards. */
export function cardLinks(store: Store, inputs: CardLinksInputs) {
  const { panel } = inputs;
  const chip = store.own<'questionsChip', Chip>('questionsChip', { count: 0, key: null, hidden: true });
  let wanted: Wanted | null = null;

  /** Shows a card a link or the chip found, giving it the focus. */
  const reach = (key: string): void => {
    inputs.show(() => cardNamed(key));
    cardNamed(key, '.question-card.qc')?.focus({ preventScroll: true });
  };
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

    const state = inputs.page();
    const scope = state.scope;
    const session = scope?.workItemId === wanted.workItemId && scope.earlier !== true ? state.session : null;
    const key = wanted.card ?? (session != null && state.questions?.sessionId === session.id ? state.questions.oldest : undefined);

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
    if (!inputs.homeShown()) {
      inputs.showHome();
      return;
    }

    const wanting = wanted;

    if (!state.more || wanting.pages >= CARD_PAGES_MAX) {
      wanted = null;
      return;
    }

    wanting.reading = true;
    wanting.pages++;
    void inputs.earlier().then(
      (read) => read,
      () => false,
    ).then((read) => {
      wanting.reading = false;

      if (wanted !== wanting) {
        return;
      }

      if (!read) {
        wanted = null;
        inputs.showError('Switchboard could not find the reply that asked these questions.');
        return;
      }

      wanting.until = Date.now() + CARD_WAIT_MS;
      showWanted();
    });
  };
  /** Shows a card a link goes to; one whose reply is older than the items the page holds is read back to, as a row's waiting questions are. */
  const goto = (key: string): void => {
    const state = inputs.page();
    const workItemId = state.scope?.workItemId ?? null;

    if (workItemId !== null && state.more && cardNamed(key) === null) {
      wanted = { workItemId, card: key, until: Date.now() + CARD_WAIT_MS, pages: 0, reading: false, selected: true };
      showWanted();
      return;
    }

    reach(key);
  };

  return {
    goto,
    /** The chip's parts, as the composer draws it. */
    chip: () => {
      const { count, hidden, key } = chip.get();

      return { count, hidden, go: () => key !== null && goto(key) };
    },
    /** Runs `listener` after each change of the chip. */
    subscribe: (listener: () => void): (() => void) => chip.subscribe(() => listener()),
    /**
     * Shows the chip while the newest card that can be answered is not in view, as when the asides after it pushed it up or another tab is
     * shown; it changes only when one of its parts does.
     */
    showWaiting: (): void => {
      const state = inputs.page();
      // Every open question of the conversation counts, from the server, which reads back past the items the page holds; the chip goes to the oldest.
      const count = state.questions?.open ?? 0;
      const key = state.questions?.oldest ?? null;
      // Questions the page cannot answer, while the composer could not send, have no chip.
      const shown = key !== null && count > 0 && state.connected && state.session?.conversation === 'full';
      const card = shown ? cardNamed(key) : null;
      const before = chip.get();
      const next = shown ? { count, key, hidden: card !== null && inView(card, panel) } : { ...before, hidden: true };

      if (next.count !== before.count || next.key !== before.key || next.hidden !== before.hidden) {
        chip.set(next);
      }
    },
    showWanted,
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
