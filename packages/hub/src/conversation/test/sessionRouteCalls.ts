// The conversation service's routes as the router answers a page that owns its page key, through `handleRoute` (../../routes/server.ts),
// and each 200 answer of the real service held to its route's declared response (`declared`).
import type { Route } from '@switchboard/core/route';
import { PAGE_FOCUS, SEEN, SELECT } from '@switchboard/core/selectionRoutes';
import { POOL_ACTION, ROW_ACTION, ROW_COMMAND, ROW_MOVE, ROW_OPEN, ROW_PASTE } from '@switchboard/core/rowRoutes';
import { ANSWER, CONSOLE_INPUT, PROMPT_KEY, RESUME } from '@switchboard/core/sessionInputRoutes';
import { CARD_DISMISS, CARD_DRAFT, COMMANDS, CONTEXT_DETAILS, PROMPT, SEND } from '@switchboard/protocol/sessionRoutes';
import { CONVERSATION_HISTORY, TICKET_HISTORY, PAGE_TABS } from '@switchboard/protocol/viewRoutes';
import { handleRoute } from '../../routes/server.js';
import { declared } from '../../routes/test/declared.js';
import type { Reply, RouteReply } from '../../routes/server.js';
import type { ConversationService } from '../conversation.js';
import type { PageConsole } from '../../sessions/console.js';

/** The service's route methods, each by the route it answers. */
const ROUTES = {
  select: SELECT,
  seen: SEEN,
  pageFocus: PAGE_FOCUS,
  history: CONVERSATION_HISTORY,
  pageHistory: TICKET_HISTORY,
  pageTabs: PAGE_TABS,
  rowAction: ROW_ACTION,
  poolAction: POOL_ACTION,
  rowMove: ROW_MOVE,
  rowCommand: ROW_COMMAND,
  rowOpen: ROW_OPEN,
  rowPaste: ROW_PASTE,
  send: SEND,
  cardDraft: CARD_DRAFT,
  cardDismiss: CARD_DISMISS,
  answer: ANSWER,
  resume: RESUME,
  prompt: PROMPT,
  promptKey: PROMPT_KEY,
  contextDetails: CONTEXT_DETAILS,
  commands: COMMANDS,
} satisfies { [K in keyof ConversationService]?: Route<unknown, unknown> };

/** `service`, with each route method's 200 answers checked by {@link declared}, so a test that calls one directly checks it too. */
export function declaredAnswers(service: ConversationService): ConversationService {
  for (const [name, route] of Object.entries(ROUTES) as [keyof typeof ROUTES, Route<unknown, unknown>][]) {
    const method = service[name].bind(service) as (key: string, input: unknown) => Reply | Promise<Reply>;

    Object.defineProperty(service, name, {
      value: (key: string, input: unknown) => {
        const reply = method(key, input);

        return reply instanceof Promise ? reply.then((one) => declared(route, one)) : declared(route, reply);
      },
    });
  }

  return service;
}

/** The route's answer to `body`, whose `window` names the page key. */
async function routed<I, O>(route: Route<I, O>, handle: (key: string, input: I) => RouteReply<O> | Promise<RouteReply<O>>, body: Record<string, unknown>): Promise<Reply> {
  const reply = await handleRoute(route, async (input, { key }) => handle(key, input)).answer(body, { key: String(body['window']), remote: false });

  return declared(route as Route<unknown, unknown>, reply);
}

type Service = Pick<ConversationService, 'send' | 'cardDraft' | 'cardDismiss' | 'answer' | 'resume' | 'prompt' | 'promptKey' | 'contextDetails' | 'commands'>;

export const sendVia = (service: Service, body: Record<string, unknown>) => routed(SEND, (key, input) => service.send(key, input), body);
export const cardDraftVia = (service: Service, body: Record<string, unknown>) => routed(CARD_DRAFT, (key, input) => service.cardDraft(key, input), body);
export const cardDismissVia = (service: Service, body: Record<string, unknown>) => routed(CARD_DISMISS, (key, input) => service.cardDismiss(key, input), body);
export const answerVia = (service: Service, body: Record<string, unknown>) => routed(ANSWER, (key, input) => service.answer(key, input), body);
export const resumeVia = (service: Service, body: Record<string, unknown>) => routed(RESUME, (key, input) => service.resume(key, input), body);
export const promptVia = (service: Service, body: Record<string, unknown>) => routed(PROMPT, (key, input) => service.prompt(key, input), body);
export const promptKeyVia = (service: Service, body: Record<string, unknown>) => routed(PROMPT_KEY, (key, input) => service.promptKey(key, input), body);
export const contextDetailsVia = (service: Service, body: Record<string, unknown>) => routed(CONTEXT_DETAILS, (key, input) => service.contextDetails(key, input), body);
export const commandsVia = (service: Service, body: Record<string, unknown>) => routed(COMMANDS, (key, input) => service.commands(key, input), body);
export const consoleInputVia = (console: Pick<PageConsole, 'input'>, body: Record<string, unknown>) => routed(CONSOLE_INPUT, (key, input) => console.input(key, input), body);
