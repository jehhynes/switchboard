// The conversation service's and the questions' routes as the router answers a page that owns its page key, through `handleRoute` (../../routes/http.ts),
// and each 200 answer of the real service held to its route's declared response (`declared`).
import type { Route } from '@switchboard/core/route';
import { SEEN } from '@switchboard/core/selectionRoutes';
import { ANSWER, CONSOLE_INPUT, PROMPT_KEY, RESUME } from '@switchboard/core/sessionInputRoutes';
import { CARD_DISMISS, CARD_DRAFT, COMMANDS, CONTEXT_DETAILS, PROMPT, SEND } from '@switchboard/protocol/sessionRoutes';
import { CONVERSATION_HISTORY } from '@switchboard/protocol/viewRoutes';
import { handleRoute } from '../../routes/routeHandler.js';
import { declared, declaredMethods } from '../../routes/test/declared.js';
import type { Reply, RouteReply } from '../../routes/routeHandler.js';
import type { ConversationService } from '../conversation.js';
import type { Questions } from '../questions.js';
import type { PageConsole } from '../../sessions/console.js';

/** The service's route methods, each by the route it answers. */
const ROUTES = {
  seen: SEEN,
  history: CONVERSATION_HISTORY,
  send: SEND,
  answer: ANSWER,
  resume: RESUME,
  prompt: PROMPT,
  promptKey: PROMPT_KEY,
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

/** The route's answer to `body`, whose `pageKey` names the page key. */
async function routed<I, O>(route: Route<I, O>, handle: (key: string, input: I) => RouteReply<O> | Promise<RouteReply<O>>, body: Record<string, unknown>): Promise<Reply> {
  const reply = await handleRoute(route, async (input, { key }) => handle(key, input)).answer(body, { key: String(body['pageKey']), remote: false });

  return declared(route as Route<unknown, unknown>, reply);
}

type Service = Pick<ConversationService, 'send' | 'answer' | 'resume' | 'prompt' | 'promptKey' | 'contextDetails' | 'commands'>;

export const sendVia = (service: Service, body: Record<string, unknown>) => routed(SEND, (key, input) => service.send(key, input), body);
export const cardDraftVia = (questions: Pick<Questions, 'cardDraft'>, body: Record<string, unknown>) => routed(CARD_DRAFT, (key, input) => questions.cardDraft(key, input), body);
export const cardDismissVia = (questions: Pick<Questions, 'cardDismiss'>, body: Record<string, unknown>) => routed(CARD_DISMISS, (key, input) => questions.cardDismiss(key, input), body);
export const answerVia = (service: Service, body: Record<string, unknown>) => routed(ANSWER, (key, input) => service.answer(key, input), body);
export const resumeVia = (service: Service, body: Record<string, unknown>) => routed(RESUME, (key, input) => service.resume(key, input), body);
export const promptVia = (service: Service, body: Record<string, unknown>) => routed(PROMPT, (key, input) => service.prompt(key, input), body);
export const promptKeyVia = (service: Service, body: Record<string, unknown>) => routed(PROMPT_KEY, (key, input) => service.promptKey(key, input), body);
export const contextDetailsVia = (service: Service, body: Record<string, unknown>) => routed(CONTEXT_DETAILS, (key, input) => service.contextDetails(key, input), body);
export const commandsVia = (service: Service, body: Record<string, unknown>) => routed(COMMANDS, (key, input) => service.commands(key, input), body);
export const consoleInputVia = (console: Pick<PageConsole, 'input'>, body: Record<string, unknown>) => routed(CONSOLE_INPUT, (key, input) => console.input(key, input), body);
