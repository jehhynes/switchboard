// What the page does with a select's answer (architecture.md § Web page, Opening a work item): a refusal says why, under the work item's
// placeholder or in the toast, and a failed open's Try again and Back.
import type { List } from '../list/listFeature.js';
import type { RowControlSlice } from '../list/rowControl.js';
import type { Links } from '../tabs/linksFeature.js';
import { isPhone } from './layout.js';
import type { OpeningActions } from './opening.js';
import type { PageLayoutSlice } from './pageLayout.js';
import { LIST_HASH } from './route.js';
import type { Answered, SelectionSlice } from './selection.js';
import type { Toast } from './toast.js';

/** The owners a select's answer and a failed open's controls change. */
export interface SelectAnswerOwners {
  readonly selection: Pick<SelectionSlice, 'wanted' | 'retry' | 'leave'>;
  readonly links: Pick<Links, 'refused'>;
  readonly rowControl: Pick<RowControlSlice, 'take' | 'waitsFor'>;
  readonly list: Pick<List, 'focusRow' | 'closeRowMenus'>;
  readonly layout: Pick<PageLayoutSlice, 'listChosen'>;
  readonly toast: Pick<Toast, 'refuse'>;
  /** Back to the list on a phone (browserHistory.ts). */
  back(): void;
}

export interface SelectAnswers {
  /** After a select's answer has changed the selection. */
  answered(asked: number, outcome: Answered, error: string): void;
  /** A failed open's controls: Try again asks for the open once more; Back leaves it. */
  readonly opening: OpeningActions;
}

export function selectAnswers(owners: SelectAnswerOwners): SelectAnswers {
  const { selection, links, rowControl, list, layout, toast } = owners;
  /** Back to the list from an open that failed: the work item the server still shows is the page's again, and a phone shows the list. */
  const leaveOpening = (): void => {
    const shown = selection.leave();

    // The list's keyboard place follows back to the work item shown, as after a refused select of the shown one's dropdown.
    list.focusRow(shown === null ? null : `item:${shown}`);
    rowControl.take();
    history.replaceState(history.state, '', shown === null ? '#' : `#w=${shown}`);

    if (isPhone() || shown === null) {
      owners.back();
    }
  };

  return {
    answered: (asked, outcome, error) => {
      if (outcome !== 'taken') links.refused(asked);
      if (outcome !== 'taken' && rowControl.waitsFor(`item:${asked}`)) rowControl.take();

      if (outcome === 'refused') {
        // Another conversation or session of the shown work item's dropdown: the shown one stays, with why above its box.
        const shown = selection.wanted();

        list.focusRow(shown === null ? null : `item:${shown}`);
        rowControl.take();
        list.closeRowMenus(`item:${asked}`);
        // A phone's list keeps its own address.
        history.replaceState(history.state, '', isPhone() && layout.listChosen() ? LIST_HASH : shown === null ? '#' : `#w=${shown}`);
        toast.refuse(error);
      }
    },
    opening: {
      retry: () => {
        selection.retry();
      },
      back: () => leaveOpening(),
    },
  };
}
