import { ARTIFACT } from '@switchboard/core/fileRoutes';
import { SEEN } from '@switchboard/core/selectionRoutes';
import { ANSWER } from '@switchboard/core/sessionInputRoutes';
import { SEND } from '@switchboard/core/conversationRoutes';
import { COMMANDS, CONTEXT_DETAILS } from '@switchboard/core/sessionRoutes';
import { CONVERSATION_HISTORY } from '@switchboard/core/conversationRoutes';
import { handleArtifact, handleSessionRoute, handleWorkItemRoute } from '../routes/routeHandler.js';
import type { RouteHandler } from '../routes/routeHandler.js';
import type { ConversationService } from './conversation.js';

/**
 * The conversation service's page routes, each in the scope its declaration names (architecture.md § Web page): the replies and states its page saw
 * and the conversation's earlier items; a message or a card's answers sent, a native request answered, the context meter's details, the slash
 * commands and an artifact's file.
 */
export function conversationRoutes(conversation: ConversationService): RouteHandler[] {
  return [
    handleWorkItemRoute(SEEN, async (input) => conversation.seen(input)),
    handleWorkItemRoute(CONVERSATION_HISTORY, async (input) => conversation.history(input)),
    handleSessionRoute(SEND, async (input, scope) => conversation.send(scope, input)),
    handleSessionRoute(ANSWER, async (input, scope) => conversation.answer(scope, input)),
    // Each reads from its provider, so the page may have moved by the answer.
    handleWorkItemRoute(CONTEXT_DETAILS, async (input, scope) => {
      const reply = await conversation.contextDetails(input);

      return scope.recheck() ?? reply;
    }),
    handleWorkItemRoute(COMMANDS, async (input, scope) => {
      const reply = await conversation.commands(input);

      return scope.recheck() ?? reply;
    }),
    handleArtifact(ARTIFACT, (name, scope) => conversation.artifactFile(scope, name)),
  ];
}
