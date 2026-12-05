import { ClaudeConversationAdapter, ClaudeTitles, ClaudeTranscripts } from '@switchboard/claude';
import type { ClaudeConversationDeps } from '@switchboard/claude';
import { ConversationService } from '../conversation/conversation.js';
import type { ConversationServiceDeps } from '../conversation/conversation.js';
import { BUILT_IN_KEY_LABELS } from './sourcePlugins.js';

/**
 * A conversation service's deps with the fields Claude's adapter takes besides them: Claude's projects folder, and the most one transcript read
 * holds, smaller than the default to test bounded reads. Without `titles`, Claude's names alone are read, and without `keyLabels`, the built-in
 * kinds' key labels name sources.
 */
export type ClaudeServiceDeps = Omit<ConversationServiceDeps, 'titles' | 'keyLabels'> &
  Partial<Pick<ConversationServiceDeps, 'titles' | 'keyLabels'>> &
  Pick<ClaudeConversationDeps, 'claudeConfig' | 'screen' | 'claudeUsage' | 'providerTitle'> & { projectsDir: string; transcriptReadBytes?: number };

/** A conversation service with Claude's adapter for Claude's sessions, built from the same deps, then the adapters `deps` gives by provider ID. */
export function claudeService(deps: ClaudeServiceDeps): ConversationService {
  const { projectsDir, claudeConfig: _config, screen: _screen, transcriptReadBytes, claudeUsage: _usage, providerTitle: _title, ...service } = deps;
  // One reader per transcript file for the titles and the conversation, as Claude's provider builds them.
  const transcripts = new ClaudeTranscripts(projectsDir, transcriptReadBytes);

  return new ConversationService({
    ...service,
    titles: deps.titles ?? new Map([['claude', new ClaudeTitles({ transcripts, now: deps.now })]]),
    keyLabels: deps.keyLabels ?? (() => BUILT_IN_KEY_LABELS),
    adapters: (changed, sink) => new Map([['claude', new ClaudeConversationAdapter({ ...deps, transcripts }, changed)], ...(deps.adapters?.(changed, sink) ?? [])]),
  });
}
