// The composer's messages on their way to the session (architecture.md § Web page, Requests): each sent once by an opId kept over a reload, and
// each not-sent event matched to the send it refuses, whether that send has answered yet or not.
import type { MessageView } from '@switchboard/protocol';
import { SEND } from '@switchboard/protocol/sessionRoutes';
import type { Send } from '@switchboard/protocol/sessionRoutes';
import type { Route as Declared } from '@switchboard/core/route';
import { REFUSAL } from '@switchboard/core/route';
import type { Called } from '../connection/call.js';
import { transient } from '../connection/request.js';
import type { Answer } from '../connection/request.js';
import { device } from '../shell/deviceStorage.js';
import { isAnswerMessage } from './answersBubble.js';

/** How long a message's send is tried again on a transient failure, with the same `opId`; one try's deadline is core's `SEND_TRY_MS`. */
export const SEND_RETRY_MS = 30_000;
/** Where the page keeps the `opId` of each message sent without a settled answer. */
const SEND_OPS = 'switchboard.sendOps';

export interface MessageSendInputs {
  /** Calls a declared route whose `opId` makes a repeat harmless, trying a transient failure again for `retryFor` with the input `build` gives then. */
  callRetrying<I extends Record<string, unknown>, O>(route: Declared<I, O>, build: () => NoInfer<I>, retryFor: number): Promise<Called<O, Answer>>;
  newOp(): string;
}

/** A send's outcome: the server took it, a not-sent event refused it before its answer came, or it failed with why. */
export type SendOutcome = { taken: true } | { refused: string } | { failed: string };

type Kept = Record<string, { key: string; opId: string }>;

export function messageSends({ callRetrying, newOp }: MessageSendInputs) {
  // The messages this page sent, by ID, and why each not-sent event whose send had not answered refused it, so a late refusal finds its send.
  const mine = new Set<string>();
  const unsent = new Map<string, string>();
  /**
   * The `opId` of the last message each work item sent without an answer that settled it, with its session, launch and text, so the same
   * message sent again, from here or after a reload, reuses it and the server types it once; another message from the same work item replaces it.
   */
  const kept = (): Kept => {
    const all = device.readJson(SEND_OPS);

    return all !== null && typeof all === 'object' && !Array.isArray(all) ? (all as Kept) : {};
  };
  /** Keeps `op` as the work item's unsettled send, or with null settles `settled`, only while it is still the one kept, as another page of this device may have kept a newer one. */
  const keep = (workItemId: number | null, op: { key: string; opId: string } | null, settled?: string): void => {
    if (workItemId === null) {
      return;
    }

    const all = kept();

    if (op === null && all[String(workItemId)]?.opId !== settled) {
      return;
    }

    delete all[String(workItemId)];

    // Refused: kept for this page only through the retries.
    device.writeJson(SEND_OPS, op === null ? all : Object.fromEntries([...Object.entries(all), [String(workItemId), op]].slice(-20)));
  };
  /** Why a message was not sent: the server's reason, or the plain words for no answer. */
  const notSent = (answer: Answer): string => (transient(answer.failure) ? `Your message was not sent. ${String(answer.body['error'])}` : String(answer.body['error'] ?? 'Your message was not sent. Try again.'));

  return {
    /**
     * Sends a work item's message to the session `target` names, at the scope generation `scopeGen` gives at each try. A send whose answer was
     * lost is tried again with the same opId, by the retries and by the next send of the same text, so the server types it once however often it
     * arrives.
     */
    async send(from: number | null, scopeGen: () => number, target: { sessionId: string; launch: string | null }, text: string, command: boolean, dictated: boolean): Promise<SendOutcome> {
      const sendKey = JSON.stringify([target.sessionId, target.launch, text, command]);
      const before = from === null ? undefined : kept()[String(from)];
      const op = before?.key === sendKey ? before.opId : newOp();

      keep(from, { key: sendKey, opId: op });

      const called = await callRetrying(SEND, (): Send => ({ scopeGen: scopeGen(), opId: op, ...target, text, ...(command ? { command: true } : {}), ...(dictated ? { dictated: true } : {}) }), SEND_RETRY_MS);
      const failed = 'failed' in called ? called.failed : null;

      // Settled: taken, or refused for good. No answer, an answer the page cannot read, or a refusal for a page key or scope generation the page
      // has not caught up with after a reconnect, which the server gives before it looks at the opId, leaves it unsettled.
      if (failed === null || failed.failure === 'bad' || (failed.status === 409 && failed.body['code'] !== REFUSAL.scopeChanged)) {
        keep(from, null, op);
      }

      if (failed !== null) {
        return { failed: notSent(failed) };
      }

      const id = (called as { value: { message: MessageView } }).value.message.id;
      const late = unsent.get(id);

      if (late !== undefined) {
        unsent.delete(id);
        return { refused: late };
      }

      mine.add(id);
      return { taken: true };
    },
    /**
     * A not-sent event for a message: true when its text goes back to its own work item's draft, as for one this page sent or one the server
     * gives back; an answer message's questions reopen on their card instead, and one whose send has not answered waits for it.
     */
    notSent(message: MessageView, error: string, giveBack: boolean): boolean {
      if (isAnswerMessage(message.text)) {
        mine.delete(message.id);
        return false;
      }

      if (mine.delete(message.id) || giveBack) {
        return true;
      }

      unsent.set(message.id, error);

      for (const old of [...unsent.keys()].slice(0, -50)) {
        unsent.delete(old);
      }

      return false;
    },
    /** Why a message the server reported not sent was not, taken from this page's record; undefined when it has none. */
    takeUnsent(messageId: string): string | undefined {
      const late = unsent.get(messageId);

      unsent.delete(messageId);
      return late;
    },
  };
}

export type MessageSends = ReturnType<typeof messageSends>;
