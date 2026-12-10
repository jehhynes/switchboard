import type { ModelShown } from '../list/modelSelect.js';

/**
 * New session in this work item…'s draft: the work item its session will start in, the provider and model chosen, the providers installed
 * with their models (null and empty while they load), the opId its send keeps across retries so the server starts one session, and whether
 * that send waits for its answer.
 */
export interface NewDraft extends ModelShown {
  readonly workItemId: number;
  readonly opId: string;
  readonly sending: boolean;
}
