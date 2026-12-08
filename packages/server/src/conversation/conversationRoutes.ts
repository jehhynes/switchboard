import { ARTIFACT } from '@switchboard/core/fileRoutes';
import { SEEN } from '@switchboard/core/selectionRoutes';
import { ANSWER } from '@switchboard/core/sessionInputRoutes';
import { COMMANDS, CONTEXT_DETAILS, SEND } from '@switchboard/protocol/sessionRoutes';
import { CONVERSATION_HISTORY } from '@switchboard/protocol/viewRoutes';
import { handleArtifact, handleRoute } from '../routes/routeHandler.js';
import type { RouteHandler } from '../routes/routeHandler.js';
import type { ConversationService } from './conversation.js';

/**
 * The conversation service's page routes, each for the page that owns the key (architecture.md § Web page): the replies and states its page saw
 * and the conversation's earlier items; a message or a card's answers sent, a native request answered, the context meter's details, the slash
 * commands and an artifact's file.
 */
export function conversationRoutes(conversation: ConversationService): RouteHandler[] {
  return [
    handleRoute(SEEN, async (input, { key }) => conversation.seen(key, input)),
    handleRoute(CONVERSATION_HISTORY, async (input, { key }) => conversation.history(key, input)),
    handleRoute(SEND, async (input, { key }) => conversation.send(key, input)),
    handleRoute(ANSWER, async (input, { key }) => conversation.answer(key, input)),
    handleRoute(CONTEXT_DETAILS, async (input, { key }) => conversation.contextDetails(key, input)),
    handleRoute(COMMANDS, async (input, { key }) => conversation.commands(key, input)),
    handleArtifact(ARTIFACT, (name, { key }) => conversation.artifactFile(key, name)),
  ];
}
