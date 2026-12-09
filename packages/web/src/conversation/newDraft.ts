import type { ProviderDescriptor } from '@switchboard/shared/routes/newSessionRoutes';

/**
 * New session in this work item…'s draft: the work item its session will start in, the provider chosen, the providers installed (null while they load), the
 * opId its send keeps across retries so the server starts one session, and whether that send waits for its answer.
 */
export interface NewDraft {
  readonly workItemId: number;
  readonly provider: string;
  readonly installed: ReadonlyArray<Readonly<ProviderDescriptor>> | null;
  readonly opId: string;
  readonly sending: boolean;
}
