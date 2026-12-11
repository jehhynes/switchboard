import type { ProviderSessionView } from '@volant/domain/contract/provider';
import type { Session } from '@volant/domain/model';
import type { HeldInput, PromptKey, PromptScreen, TerminalPrompts } from '@volant/domain/contract/conversation';
import { NotWritten, SUPERSEDED, TYPING_PAUSE_MS } from '@volant/domain/providers/sessionWrites';
import type { ScreenPrompt } from '@volant/shared/routes/sessionRoutes';
import { PROMPT_KEY } from '@volant/shared/routes/sessionInputRoutes';
import type { PromptKeyPress } from '@volant/shared/routes/sessionInputRoutes';
import { PROMPT } from '@volant/shared/routes/sessionRoutes';
import type { SessionScope } from '../access/pageScopes.js';
import { handleSessionRoute } from '../routes/routeHandler.js';
import type { Refusal, ReplyTo, RouteHandler } from '../routes/routeHandler.js';
import { SESSION_RELAUNCHED } from './heldSessions.js';

export interface PagePromptsDeps {
  session(id: string): Session | null;
  /** A session as its provider shows it, with what it waits on. */
  providerView(session: Session): ProviderSessionView;
  /** The session's terminal prompts (`ConversationService.prompts`); none for a session whose prompts the page does not show. */
  prompts(session: Session): TerminalPrompts | undefined;
  input: Pick<HeldInput, 'reserve' | 'write'>;
  now(): number;
  /** Waits between screen reads while a prompt's cursor moves; a timer by default. */
  sleep?(ms: number): Promise<void>;
  log(line: string): void;
}

/**
 * The prompt a session's terminal shows, as the page reads and answers it: read from the screen, and answered one key
 * at a time under the session's input reservation, each key only while the screen is the one checked for it.
 */
export class PagePrompts {
  /** Each `prompt-key`'s answer, kept from when it starts, by page key and `opId`, so a retried key is never pressed twice. */
  readonly #promptKeys = new Map<string, Promise<ReplyTo<typeof PROMPT_KEY>>>();

  constructor(private readonly deps: PagePromptsDeps) {}

  /**
   * Reads the current session's terminal prompt and screen rows through its adapter, or returns a refusal.
   */
  async #promptOf(scope: SessionScope): Promise<{ refused: Refusal } | ({ session: Session; prompts: TerminalPrompts } & PromptScreen)> {
    const refused = scope.recheck();

    if (refused !== null) {
      return { refused };
    }

    const session = this.deps.session(scope.sessionId);
    const prompts = session === null ? undefined : this.deps.prompts(session);

    if (session === null || prompts === undefined) {
      return { refused: { status: 409, body: { error: "This session's prompts are not shown on the page." } } };
    }

    if (!this.deps.providerView(session).pending.some((one) => one.shape === 'terminal-prompt')) {
      return { refused: { status: 409, body: { error: 'The session is not waiting on a prompt.' } } };
    }

    const screen = await prompts.read(session);
    // The page may have moved while the screen was read, and the next key would go to the session it left.
    const moved = scope.recheck();

    if (moved !== null) {
      return { refused: moved };
    }

    if (screen === null) {
      return { refused: { status: 409, body: { error: 'The terminal host did not show the screen. Answer in the terminal.' } } };
    }

    return { session, prompts, ...screen };
  }

  /**
   * `prompt` (`PROMPT`): `{prompt}`, the current session's terminal prompt, or null when its screen shows none.
   * Refusal with 409 when the session cannot show a prompt on the page or is not waiting on one.
   */
  async prompt(scope: SessionScope): Promise<ReplyTo<typeof PROMPT>> {
    const found = await this.#promptOf(scope);

    return 'refused' in found ? found.refused : { status: 200, body: { prompt: found.prompt } };
  }

  /** A repeated `prompt-key`'s first answer, by its page key and `opId`, so a retried key is never pressed twice. */
  pressed(key: string, opId: string): Promise<ReplyTo<typeof PROMPT_KEY>> | undefined {
    return this.#promptKeys.get(`${key} ${opId}`);
  }

  /**
   * `prompt-key` (`PROMPT_KEY`) presses one key on the prompt the page showed: an option's digit,
   * `escape` or `next` (→ on a question form); an unnumbered option of a start prompt is reached with the arrows, then Enter once the screen
   * shows the cursor on it. It takes the session's input reservation, reads the screen again, and refuses with 409 when the screen no longer
   * shows that prompt (`prompt` is its id), the key is not one of its own, or a key was typed in a terminal in the last 1.5 s. Each key
   * and the Enter are written only while the screen is the one checked for them, so output or a key typed in between refuses them too; a
   * repeated `opId` answers the first result. Keys take the session's lane in the order they come, so a second key is checked against the screen
   * the first one left.
   */
  async promptKey(scope: SessionScope, { opId, launch, prompt, key }: PromptKeyPress): Promise<ReplyTo<typeof PROMPT_KEY>> {
    return this.#keep(scope.key, opId, this.#pressPromptKey(scope, launch, prompt, key));
  }

  /** Keeps the router's refusal of a `prompt-key`'s scope as the answer to its page key's `opId`. */
  remember(key: string, opId: string, reply: ReplyTo<typeof PROMPT_KEY>): ReplyTo<typeof PROMPT_KEY> {
    void this.#keep(key, opId, Promise.resolve(reply));
    return reply;
  }

  #keep(key: string, opId: string, answer: Promise<ReplyTo<typeof PROMPT_KEY>>): Promise<ReplyTo<typeof PROMPT_KEY>> {
    this.#promptKeys.set(`${key} ${opId}`, answer);

    for (const old of [...this.#promptKeys.keys()].slice(0, -100)) {
      this.#promptKeys.delete(old);
    }

    return answer;
  }

  async #pressPromptKey(scope: SessionScope, launch: string | null, id: string, key: PromptKey): Promise<ReplyTo<typeof PROMPT_KEY>> {
    const { sessionId } = scope;

    if ((this.deps.session(sessionId)?.launchId ?? null) !== launch) {
      return { status: 409, body: { error: SESSION_RELAUNCHED } };
    }

    const reservation = await this.deps.input.reserve(sessionId, launch, 'answer');

    if ('refused' in reservation) {
      return { status: 409, body: { error: reservation.refused } };
    }

    // Each key goes only while the press still holds the session's lane: a Stop can take it while the screen is read.
    const write = async (data: string, rev: number): Promise<void> => {
      if (!reservation.current()) {
        throw new NotWritten(SUPERSEDED);
      }

      await this.deps.input.write(sessionId, data, rev);
    };

    try {
      const found = await this.#promptOf(scope);

      if ('refused' in found) {
        return found.refused;
      }

      if (found.prompt === null || found.prompt.id !== id) {
        return { status: 409, body: { error: 'The terminal shows something else now. Answer there, or try again here.' } };
      }

      const allowed = key === 'escape' || (key === 'next' ? found.prompt.next : found.prompt.options.some((option) => option.key === key));

      if (!allowed) {
        return { status: 409, body: { error: 'The prompt has no such choice.' } };
      }

      if (found.keyAt !== null && this.deps.now() - found.keyAt < TYPING_PAUSE_MS) {
        return { status: 409, body: { error: 'A key was just typed in the terminal. Try again in a moment.' } };
      }

      const input = found.prompts.keys(found.rows, key);
      const movedAt = this.deps.now();

      // Each key goes to a screen checked for it: the first to the one just read, each later arrow to a fresh read of the same prompt.
      for (const [index, data] of input.keys.entries()) {
        const screen = index === 0 ? { rev: found.rev } : await this.#samePromptAgain(scope, found.prompt, movedAt);

        if ('refused' in screen) {
          return screen.refused;
        }

        await write(data, screen.rev);
      }

      if (input.confirm) {
        const on = await this.#cursorOn(scope, found.prompt, key, movedAt);

        if ('refused' in on) {
          return on.refused;
        }

        await write('\r', on.rev);
      }

      this.deps.log(`session ${sessionId}: the page answered its prompt with ${key}`);
      return { status: 200, body: { done: true } };
    } catch (error) {
      return { status: 409, body: { error: `The key was not sent: ${(error as Error).message}` } };
    } finally {
      reservation.release();
    }
  }

  /** The revision of a screen that still shows the prompt, wherever its cursor is, with no key typed in a terminal since `movedAt`; or why not. */
  async #samePromptAgain(scope: SessionScope, shown: ScreenPrompt, movedAt: number): Promise<{ rev: number } | { refused: Refusal }> {
    const found = await this.#promptOf(scope);

    if ('refused' in found) {
      return { refused: found.refused };
    }

    if (found.keyAt !== null && found.keyAt >= movedAt) {
      return { refused: { status: 409, body: { error: 'A key was typed in the terminal while the page answered. Answer there, or try again here.' } } };
    }

    return found.prompt === null || !found.prompts.same(found.prompt, shown) ? { refused: { status: 409, body: { error: 'The terminal shows something else now. Answer there, or try again here.' } } } : { rev: found.rev };
  }

  /**
   * Waits up to a second for the screen to show the cursor on the start prompt's option `key`, so Enter confirms only that option of that
   * prompt: the revision of the screen that shows it, or why not, when the prompt changed or a key was typed in a terminal since the arrows were sent.
   */
  async #cursorOn(scope: SessionScope, shown: ScreenPrompt, key: PromptKey, movedAt: number): Promise<{ rev: number } | { refused: Refusal }> {
    for (let read = 0; read < 20; read++) {
      if (read > 0) {
        await (this.deps.sleep?.(50) ?? new Promise((resolve) => setTimeout(resolve, 50)));
      }

      const found = await this.#promptOf(scope);

      if ('refused' in found) {
        return { refused: found.refused };
      }

      if (found.keyAt !== null && found.keyAt >= movedAt) {
        return { refused: { status: 409, body: { error: 'A key was typed in the terminal while the page answered. Answer there, or try again here.' } } };
      }

      if (found.prompt === null || !found.prompts.same(found.prompt, shown)) {
        return { refused: { status: 409, body: { error: 'The terminal shows something else now. Answer there, or try again here.' } } };
      }

      if (found.prompt.options.find((option) => option.selected)?.key === key) {
        return { rev: found.rev };
      }
    }

    return { refused: { status: 409, body: { error: 'The cursor did not reach the option. Answer in the terminal.' } } };
  }
}

/** The `prompt` and `prompt-key` routes, for the page's current session or an earlier one that takes a reply. */
export function pagePromptRoutes(prompts: PagePrompts): RouteHandler[] {
  return [
    handleSessionRoute(PROMPT, async (_input, scope) => prompts.prompt(scope), { earlier: true }),
    handleSessionRoute(PROMPT_KEY, async (input, scope) => prompts.promptKey(scope, input), {
      before: ({ opId }, { key }) => prompts.pressed(key, opId),
      refused: (why, { key }, { opId }) => prompts.remember(key, opId, why),
      // A background session's prompt is answered in it, which does not make it the work item's session.
      earlier: true,
    }),
  ];
}
