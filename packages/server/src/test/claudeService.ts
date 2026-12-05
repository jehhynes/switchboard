import { ClaudeConversationAdapter } from '@switchboard/claude';
import type { ClaudeConversationDeps } from '@switchboard/claude';
import { ConversationService } from '../conversation/conversation.js';
import type { ConversationServiceDeps } from '../conversation/conversation.js';

/** A conversation service's deps with the fields Claude's adapter takes besides them. */
export type ClaudeServiceDeps = ConversationServiceDeps & Pick<ClaudeConversationDeps, 'claudeConfig' | 'screen' | 'transcriptReadBytes' | 'claudeUsage' | 'providerTitle'>;

/** A conversation service with Claude's adapter first, built from the same deps, as the server's root builds it, then the adapters `deps` gives. */
export function claudeService(deps: ClaudeServiceDeps): ConversationService {
  const { claudeConfig: _config, screen: _screen, transcriptReadBytes: _bytes, claudeUsage: _usage, providerTitle: _title, ...service } = deps;

  return new ConversationService({ ...service, adapters: (changed, sink) => [new ClaudeConversationAdapter(deps, changed), ...(deps.adapters?.(changed, sink) ?? [])] });
}
