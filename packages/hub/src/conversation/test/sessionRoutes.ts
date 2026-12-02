// The shown session's routes as the router answers a page that owns its page key: the body parsed by the route's declaration, a malformed one
// refused with 400 and the declaration's reason, then the handler with the body's page key (`handleRoute` in ../src/server.ts).
import type { Route } from '@switchboard/core/route';
import { ANSWER, CONSOLE_INPUT, PROMPT_KEY, RESUME } from '@switchboard/core/sessionInputRoutes';
import { COMMANDS, CONTEXT_DETAILS, PROMPT, SEND } from '@switchboard/protocol/sessionRoutes';
import type { ConversationService } from '../conversation.js';
import type { PageConsole } from '../../sessions/console.js';

type Refused = { status: number; body: { error: string } };

function routed<I, R>(route: Route<I, unknown>, handle: (key: string, input: I) => R, body: Record<string, unknown>): R | Refused {
  const input = route.input.parse(body);

  return 'error' in input ? { status: 400, body: { error: input.error } } : handle(String(body['window']), input.value);
}

type Service = Pick<ConversationService, 'send' | 'answer' | 'resume' | 'prompt' | 'promptKey' | 'contextDetails' | 'commands'>;

export const sendVia = (service: Service, body: Record<string, unknown>) => routed(SEND, (key, input) => service.send(key, input), body);
export const answerVia = (service: Service, body: Record<string, unknown>) => routed(ANSWER, (key, input) => service.answer(key, input), body);
export const resumeVia = (service: Service, body: Record<string, unknown>) => routed(RESUME, (key, input) => service.resume(key, input), body);
export const promptVia = (service: Service, body: Record<string, unknown>) => routed(PROMPT, (key, input) => service.prompt(key, input), body);
export const promptKeyVia = (service: Service, body: Record<string, unknown>) => routed(PROMPT_KEY, (key, input) => service.promptKey(key, input), body);
export const contextDetailsVia = (service: Service, body: Record<string, unknown>) => routed(CONTEXT_DETAILS, (key, input) => service.contextDetails(key, input), body);
export const commandsVia = (service: Service, body: Record<string, unknown>) => routed(COMMANDS, (key, input) => service.commands(key, input), body);
export const consoleInputVia = (console: Pick<PageConsole, 'input'>, body: Record<string, unknown>) => routed(CONSOLE_INPUT, (key, input) => console.input(key, input), body);
