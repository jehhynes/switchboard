import type { ScreenPrompt } from '@switchboard/protocol';
import type { CardDraft } from '../conversation/cardDraft.js';
import type { DotView } from '../connection/connectionView.js';


/** What the page keeps beside the server's state: open folds and the cards. */
export interface PageUiState {
  open: Set<string>;
  cards: Map<string, CardDraft>;
  /** What the operator picked or typed for a Codex request's questions, by `<request ID>:<question ID>`. */
  requestValues: Map<string, string>;
  /** Whether a narrow screen shows the list rather than the conversation: after Back, or before a work item is opened. */
  list: boolean;
  /** The prompt the session waits on in its terminal, as last read, for the session it was read for; a key being sent waits. */
  prompt: { sessionId: string; prompt: ScreenPrompt | null; sending: boolean } | null;
  /** The connection's dot in the conversation's head (connectionView.tsx); none before the page first connected. */
  connection?: DotView | null;
}

export const newView = (): PageUiState => ({ open: new Set(), cards: new Map(), requestValues: new Map(), list: false, prompt: null });
