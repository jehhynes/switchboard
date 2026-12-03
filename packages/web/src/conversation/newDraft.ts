import type { ProviderDescriptor } from '@switchboard/core';


/**
 * New session in this work item…'s draft: the work item its session will start in, the provider chosen, the providers installed (null while they load), the
 * opId its send keeps across retries so the server starts one session, and whether that send waits for its answer.
 */
export interface NewDraft {
  workItemId: number;
  provider: string;
  installed: ProviderDescriptor[] | null;
  opId: string;
  sending: boolean;
}
