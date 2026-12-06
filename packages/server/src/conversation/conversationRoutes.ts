import { ARTIFACT } from '@switchboard/core/fileRoutes';
import { PAGE_SESSION } from '@switchboard/core/newSessionRoutes';
import { PAGE_FOCUS, SEEN, SELECT } from '@switchboard/core/selectionRoutes';
import { ANSWER, PICKER_FILES, PROMPT_KEY, RESUME, UPLOAD } from '@switchboard/core/sessionInputRoutes';
import { CARD_DISMISS, CARD_DRAFT, COMMANDS, CONTEXT_DETAILS, PROMPT, SEND } from '@switchboard/protocol/sessionRoutes';
import { CONVERSATION_HISTORY, TICKET_HISTORY, PAGE_TABS } from '@switchboard/protocol/viewRoutes';
import { handleArtifact, handleRoute, handleUpload } from '../routes/routeHandler.js';
import type { RouteHandler } from '../routes/routeHandler.js';
import type { ConversationService } from './conversation.js';

/**
 * The conversation service's page routes, each for the page that owns the key (architecture.md § Web page): opening a work item, the replies and
 * states its page saw, the page's focus, the conversation's earlier items, a ticket's History and the tabs kept for every device; a message or a
 * card's answers sent, a card's draft kept and a question dismissed, a native request answered, a resume, the prompt its terminal shows and a key
 * on it, a file the composer attaches, the context meter's details, the slash commands, the @ picker's files, New session in this work item… and
 * an artifact's file.
 */
export function conversationRoutes(conversation: ConversationService): RouteHandler[] {
  return [
    handleRoute(SELECT, async (input, { key }) => conversation.select(key, input)),
    handleRoute(SEEN, async (input, { key }) => conversation.seen(key, input)),
    handleRoute(PAGE_FOCUS, async (input, { key }) => conversation.pageFocus(key, input)),
    handleRoute(CONVERSATION_HISTORY, async (input, { key }) => conversation.history(key, input)),
    handleRoute(TICKET_HISTORY, async (input, { key }) => conversation.pageHistory(key, input)),
    handleRoute(PAGE_TABS, async (input, { key }) => conversation.pageTabs(key, input)),
    handleRoute(SEND, async (input, { key }) => conversation.send(key, input)),
    handleRoute(CARD_DRAFT, async (input, { key }) => conversation.cardDraft(key, input)),
    handleRoute(CARD_DISMISS, async (input, { key }) => conversation.cardDismiss(key, input)),
    handleRoute(ANSWER, async (input, { key }) => conversation.answer(key, input)),
    handleRoute(RESUME, async (input, { key }) => conversation.resume(key, input)),
    handleRoute(PROMPT, async (input, { key }) => conversation.prompt(key, input)),
    handleRoute(PROMPT_KEY, async (input, { key }) => conversation.promptKey(key, input)),
    handleUpload(UPLOAD, async ({ scopeGen, name }, bytes, { key }) => conversation.pageUpload(key, Number(scopeGen), name, bytes)),
    handleRoute(CONTEXT_DETAILS, async (input, { key }) => conversation.contextDetails(key, input)),
    handleRoute(COMMANDS, async (input, { key }) => conversation.commands(key, input)),
    handleRoute(PICKER_FILES, async (input, { key }) => conversation.files(key, input)),
    handleRoute(PAGE_SESSION, async (input, { key }) => conversation.pageConversation(key, input)),
    handleArtifact(ARTIFACT, (name, { key }) => conversation.artifactFile(key, name)),
  ];
}
