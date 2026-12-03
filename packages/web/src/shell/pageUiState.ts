import type { ScreenPrompt } from '@switchboard/protocol';
import type { CardDraft } from '../conversation/cardDraft.js';
import type { NewDraft } from '../conversation/newDraft.js';
import type { Dialog } from '../dialogs/dialogModel.js';
import type { DotView } from '../connection/connectionView.js';
import { COLLAPSED_GROUPS } from '../list/listState.js';


/** What the page keeps beside the server's state: open folds, the open dropdown and the cards. */
export interface PageUiState {
  open: Set<string>;
  picker: boolean;
  cards: Map<string, CardDraft>;
  /** What the operator picked or typed for a Codex request's questions, by `<request ID>:<question ID>`. */
  requestValues: Map<string, string>;
  /** The list's collapsed groups, by key. */
  collapsed: Set<string>;
  /** The Done bands the operator opened or closed, by `<group>:<band>`; the rest follow `OPEN_BANDS`. Kept until the page reloads. */
  bands: Map<string, boolean>;
  /** Whether a narrow screen shows the list rather than the conversation: after Back, or before a work item is opened. */
  list: boolean;
  /** The work items' drawer, outside the phone's layout until the list column fits: shown by its button or a key ('open'), by a pointer resting on its sliver ('hover'), or hidden (null). Never kept. */
  drawer: 'open' | 'hover' | null;
  /** Whether the header's actions menu is open, and in it the Open link submenu. */
  actions: boolean;
  linkMenu: boolean;
  /** Whether the actions menu's Copy submenu, for a row with several drafts, is open. */
  copyMenu: boolean;
  /** The pool ticket row whose menu is open in the list, by its key, or null. */
  rowMenu: string | null;
  /** The dialog over the page that asks before an action, picks a snooze, or shows a draft to copy by hand. */
  dialog: Dialog | null;
  /** A row action is running, so its controls wait. */
  acting: boolean;
  /**
   * New session in this work item…'s draft in the shown work item (architecture.md § Web page), which starts nothing until its first message is sent; null
   * while the page shows a session.
   */
  newDraft: NewDraft | null;
  /** The prompt the session waits on in its terminal, as last read, for the session it was read for; a key being sent waits. */
  prompt: { sessionId: string; prompt: ScreenPrompt | null; sending: boolean } | null;
  /** Whether the shown strip's More menu is open. */
  tabMenu: boolean;
  /** The connection's dot in the conversation's head (connectionView.tsx); none before the page first connected. */
  connection?: DotView | null;
}

export const newView = (): PageUiState => ({ open: new Set(), picker: false, cards: new Map(), requestValues: new Map(), collapsed: new Set(COLLAPSED_GROUPS), bands: new Map(), list: false, drawer: null, actions: false, linkMenu: false, copyMenu: false, rowMenu: null, dialog: null, acting: false, prompt: null, newDraft: null, tabMenu: false });
