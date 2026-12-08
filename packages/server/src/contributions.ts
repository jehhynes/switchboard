import type { LinkKinds } from '@switchboard/domain/links/linkKinds';
import type { ProviderContributions } from '@switchboard/domain/contract/provider';
import type { HolderLookup } from '@switchboard/holder';
import type { WorkActions } from './work-item-actions/workActions.js';

/**
 * What the composition root registers besides its sources and code hosts: the providers sessions run in, the link kinds that name links and the
 * work item actions rows offer. One value, which the root gives the server and the snapshot worker it runs alike, so both threads show the same.
 */
export interface Contributions {
  /** In registration order; the first is the default `sessions.provider`. */
  providers: ProviderContributions<HolderLookup>;
  /** In the order a URL is tried. */
  linkKinds: LinkKinds;
  /** In menu order. */
  workActions: WorkActions;
}
