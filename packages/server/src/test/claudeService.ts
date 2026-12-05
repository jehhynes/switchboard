import { ClaudeConversationAdapter, ClaudeTitles } from '@switchboard/claude';
import type { ClaudeConversationDeps } from '@switchboard/claude';
import { ConversationService } from '../conversation/conversation.js';
import type { ConversationServiceDeps } from '../conversation/conversation.js';

/** A conversation service's deps with the fields Claude's adapter takes besides them; without `titles`, Claude's names alone are read. */
export type ClaudeServiceDeps = Omit<ConversationServiceDeps, 'titles'> & Partial<Pick<ConversationServiceDeps, 'titles'>> & Pick<ClaudeConversationDeps, 'projectsDir' | 'claudeConfig' | 'screen' | 'transcriptReadBytes' | 'claudeUsage' | 'providerTitle'>;

/** A conversation service with Claude's adapter first, built from the same deps, as the server's root builds it, then the adapters `deps` gives. */
export function claudeService(deps: ClaudeServiceDeps): ConversationService {
  const { projectsDir: _projects, claudeConfig: _config, screen: _screen, transcriptReadBytes: _bytes, claudeUsage: _usage, providerTitle: _title, ...service } = deps;

  return new ConversationService({
    ...service,
    titles: deps.titles ?? new Map([['claude', new ClaudeTitles({ projectsDir: deps.projectsDir, now: deps.now })]]),
    adapters: (changed, sink) => [new ClaudeConversationAdapter(deps, changed), ...(deps.adapters?.(changed, sink) ?? [])],
  });
}
