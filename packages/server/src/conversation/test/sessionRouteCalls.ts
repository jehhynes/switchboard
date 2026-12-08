// The conversation service's, the questions' and the terminal prompts' routes as the router answers a page that owns its page key, through their
// route handlers and the router's scope check, and each 200 answer of the real service held to its route's declared response (`declared`).
import type { Route } from '@switchboard/core/route';
import { SEEN } from '@switchboard/core/selectionRoutes';
import { ANSWER, CONSOLE_INPUT, PROMPT_KEY } from '@switchboard/core/sessionInputRoutes';
import { SEND } from '@switchboard/core/conversationRoutes';
import { CARD_DISMISS, CARD_DRAFT } from '@switchboard/core/questionRoutes';
import { COMMANDS, CONTEXT_DETAILS, PROMPT } from '@switchboard/core/sessionRoutes';
import { CONVERSATION_HISTORY } from '@switchboard/core/conversationRoutes';
import type { PageScope, ScopeSource } from '../../access/pageScopes.js';
import { declared, declaredMethods } from '../../routes/test/declared.js';
import type { Reply, RouteHandler } from '../../routes/routeHandler.js';
import type { ConversationService } from '../conversation.js';
import { conversationRoutes } from '../conversationRoutes.js';
import type { Questions } from '../questions.js';
import { questionRoutes } from '../questions.js';
import type { PageConsole } from '../../sessions/console.js';
import { consoleRoute } from '../../sessions/console.js';
import type { PagePrompts } from '../../sessions/terminalPrompts.js';
import { pagePromptRoutes } from '../../sessions/terminalPrompts.js';

/** The service's route methods, each by the route it answers. */
const ROUTES = {
  seen: SEEN,
  history: CONVERSATION_HISTORY,
  send: SEND,
  answer: ANSWER,
  contextDetails: CONTEXT_DETAILS,
  commands: COMMANDS,
} satisfies { [K in keyof ConversationService]?: Route<unknown, unknown> };

/** `service`, with each route method's 200 answers checked by {@link declared}, so a test that calls one directly checks it too. */
export function declaredAnswers(service: ConversationService): ConversationService {
  return declaredMethods(service, ROUTES);
}

/** `questions`, with its card commands' 200 answers checked by {@link declared}. */
export function declaredQuestions(questions: Questions): Questions {
  return declaredMethods(questions, { cardDraft: CARD_DRAFT, cardDismiss: CARD_DISMISS });
}

/** The pages' scopes each route target is checked against, as the router has them. */
const SCOPES = new WeakMap<object, ScopeSource>();

/** Checks `target`'s routes against `scopes`, which a page's fake scopes stand in for with every session in the store. */
export function scopedBy<T extends object>(target: T, scopes: ScopeSource | { isPage(key: string): boolean; scope(key: string): PageScope | null }): T {
  SCOPES.set(target, 'storedSession' in scopes ? scopes : { isPage: (key) => scopes.isPage(key), scope: (key) => scopes.scope(key), storedSession: () => 'current' });
  return target;
}

/** The route's answer to `body`, whose `pageKey` names the page key, through the target's handler for it. */
async function routed(handlers: RouteHandler[], route: RouteHandler['route'], target: object, body: Record<string, unknown>): Promise<Reply> {
  const scopes = SCOPES.get(target);

  if (scopes === undefined) {
    throw new Error(`No page scopes for ${route.path}: call scopedBy first.`);
  }

  const reply = await handlers.find((one) => one.route === route)!.answer(body, { key: String(body['pageKey']), remote: false, scopes });

  return declared(route, reply);
}

type Service = Pick<ConversationService, 'send' | 'answer' | 'contextDetails' | 'commands'>;
const service = (one: Service) => conversationRoutes(one as ConversationService);

export const sendVia = (one: Service, body: Record<string, unknown>) => routed(service(one), SEND, one, body);
export const answerVia = (one: Service, body: Record<string, unknown>) => routed(service(one), ANSWER, one, body);
export const contextDetailsVia = (one: Service, body: Record<string, unknown>) => routed(service(one), CONTEXT_DETAILS, one, body);
export const commandsVia = (one: Service, body: Record<string, unknown>) => routed(service(one), COMMANDS, one, body);
export const cardDraftVia = (questions: Questions, body: Record<string, unknown>) => routed(questionRoutes(questions), CARD_DRAFT, questions, body);
export const cardDismissVia = (questions: Questions, body: Record<string, unknown>) => routed(questionRoutes(questions), CARD_DISMISS, questions, body);
export const promptVia = (prompts: PagePrompts, body: Record<string, unknown>) => routed(pagePromptRoutes(prompts), PROMPT, prompts, body);
export const promptKeyVia = (prompts: PagePrompts, body: Record<string, unknown>) => routed(pagePromptRoutes(prompts), PROMPT_KEY, prompts, body);
export const consoleInputVia = (console: PageConsole, body: Record<string, unknown>) => routed([consoleRoute(console)], CONSOLE_INPUT, console, body);
/** A seen command, with an `opId` of its own unless the body names one, as the page sends. */
export const seenVia = (one: ConversationService, body: Record<string, unknown>) => routed(conversationRoutes(one), SEEN, one, { opId: 'seen', ...body });
export const historyVia = (one: ConversationService, body: Record<string, unknown>) => routed(conversationRoutes(one), CONVERSATION_HISTORY, one, body);
