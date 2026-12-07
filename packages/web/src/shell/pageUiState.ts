import type { DotView } from '../connection/connectionView.js';


/** What the page keeps beside the server's state. */
export interface PageUiState {
  /** The connection's dot in the conversation's head (connectionView.tsx); none before the page first connected. */
  connection?: DotView | null;
}

export const newView = (): PageUiState => ({});
