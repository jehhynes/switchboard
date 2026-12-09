import { ClaudeConversationAdapter, ClaudeTitles, ClaudeTranscripts } from '@volant/claude';
import type { ClaudeConversationDeps } from '@volant/claude';
import type { ConversationAdapter } from '@volant/domain/contract/conversation';
import type { Store } from '../db/store.js';
import { ConversationService } from '../conversation/conversation.js';
import type { ConversationServiceDeps } from '../conversation/conversation.js';
import { Questions, questionIndex } from '../conversation/questions.js';
import type { QuestionsDeps } from '../conversation/questions.js';
import { scopedBy } from '../conversation/test/sessionRouteCalls.js';
import type { PageScopes } from '../access/pageScopes.js';
import type { PageEvents } from '../page/pageEvents.js';

/**
 * A conversation service's deps with the fields Claude's adapter takes besides them: the store its queries come from, Claude's projects folder,
 * the page's whole `PageEvents` and scopes, which the questions read too, and the most one transcript read holds, smaller than the default to test bounded reads. Without `titles`, Claude's names alone are read; without `questions`, the sessions'
 * questions are made from the same deps, with `actor` for its sign-ins.
 */
export type ClaudeServiceDeps = Omit<ConversationServiceDeps, 'titles' | 'questions' | 'conversations' | 'sessions' | 'work' | 'pageEvents' | 'pageScopes'> & { store: Store; pageEvents: PageEvents; pageScopes: PageScopes } &
  Partial<Pick<ConversationServiceDeps, 'titles'>> &
  Pick<ClaudeConversationDeps, 'claudeConfig' | 'screen' | 'claudeUsage' | 'providerTitle' | 'sleep'> & { projectsDir: string; transcriptReadBytes?: number; questions?: Questions } & Partial<Pick<QuestionsDeps, 'actor'>>;

/** The sessions' questions over a conversation service's deps, as the server makes them; without `actor`, no page has a sign-in. */
export function questionsOf(deps: Pick<ClaudeServiceDeps, 'store' | 'pageScopes' | 'pageEvents' | 'providerView' | 'tracked' | 'now' | 'listChanged'> & Partial<Pick<QuestionsDeps, 'actor' | 'questionsSettled'>>): Questions {
  const { store, pageScopes, listChanged, questionsSettled } = deps;

  return new Questions({
    index: questionIndex(store),
    conversations: store.conversations,
    sessions: store.sessions,
    operations: store.operations,
    transaction: (run) => store.transaction(run),
    pageScopes,
    pageEvents: deps.pageEvents,
    providerView: deps.providerView,
    tracked: deps.tracked,
    actor: deps.actor ?? (() => null),
    now: deps.now,
    ...(listChanged === undefined ? {} : { listChanged }),
    ...(questionsSettled === undefined ? {} : { questionsSettled }),
  });
}

/**
 * A conversation service with Claude's adapter for Claude's sessions, built from the same deps, then the adapters `deps` gives by provider ID, and
 * its questions' `hello` part.
 */
export function claudeService(deps: ClaudeServiceDeps): ConversationService {
  const { projectsDir, claudeConfig: _config, screen: _screen, transcriptReadBytes, claudeUsage: _usage, providerTitle: _title, sleep: _sleep, questions: given, actor: _actor, store, ...service } = deps;
  // One reader per transcript file for the titles and the conversation, as Claude's provider builds them.
  const transcripts = new ClaudeTranscripts(projectsDir, transcriptReadBytes);
  const questions = given ?? questionsOf(deps);
  const made = new ConversationService({
    ...service,
    conversations: store.conversations,
    sessions: store.sessions,
    work: store.work,
    questions,
    titles: deps.titles ?? new Map([['claude', new ClaudeTitles({ transcripts, now: deps.now })]]),
    adapters: (changed, sink, sessionLog) => new Map<string, ConversationAdapter>([['claude', new ClaudeConversationAdapter({ ...deps, transcripts, sessionLog }, changed)], ...(deps.adapters?.(changed, sink, sessionLog) ?? [])]),
  });

  deps.pageEvents.register(questions);
  scopedBy(questions, deps.pageScopes);
  return scopedBy(made, deps.pageScopes);
}
