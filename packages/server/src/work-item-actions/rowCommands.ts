// The list rows' commands from the web page (architecture.md § Web page): a row's controls, a pool ticket's controls, Open in VS Code and a
// link opened in the default browser.
import type { ControlName, PoolAction, RowAction, RowCommand, RowControl, RowOpen } from '@switchboard/shared/routes/workItemActionRoutes';
import { POOL_ACTION, ROW_ACTION, ROW_COMMAND, ROW_OPEN } from '@switchboard/shared/routes/workItemActionRoutes';
import type { RowTarget } from '../read-model/rowTarget.js';
import type { Why } from '../routes/commandResult.js';
import { doneOr, handleRoute, handleWorkItemRoute } from '../routes/routeHandler.js';
import type { ReplyTo, RouteHandler, RouteReply } from '../routes/routeHandler.js';

export interface RowCommandsDeps {
  /**
   * Runs one of the work item actions on a work item, named by its ID, after checking that its list row still offers it: why not, with
   * `not-offered` when it does not, or null (architecture.md § Web page).
   */
  rowAction(workItemId: number, name: ControlName, sent: RowControl): Why;
  /** Runs the page's Open in VS Code for a work item's row, after checking its row offers it now: why not, or null. */
  rowCommand(workItemId: number): Promise<string | null>;
  /** Opens a row's ticket URL or link in the default browser, the row named by its work item or pool ticket, after checking that it holds the URL now: why not, or null. */
  rowOpen(target: RowTarget, url: string): string | null;
  /** Runs one of a pool ticket's row controls, named as `rowAction`'s are, after checking that its list row still offers it: why not, or null. */
  poolAction(ticketId: number, name: ControlName, sent: RowControl): Why;
}

/** The page's row commands, each run once per page key and `opId`. */
export class RowCommands {
  constructor(private readonly deps: RowCommandsDeps) {}

  /** Each row command's answer, by page key and `opId`, so a retried one runs once; the last 100. */
  readonly #rowActions = new Map<string, RouteReply<{ done: true }>>();
  /** Each `row-open` answer, kept as `#rowActions` are. */
  readonly #rowOpens = new Map<string, RouteReply<{ opened: true }>>();
  /** Open in VS Code answers still waiting for VS Code to start, by page key and opId. */
  readonly #rowCommands = new Map<string, Promise<RouteReply<{ done: true }>>>();

  /**
   * `row-action` (`ROW_ACTION`, architecture.md § Web page): one of the server's row controls on the page's selected work item, named by its ID,
   * rechecked against its row when it runs. 409 with the refusal, such as a control the row no longer offers.
   */
  rowAction(pageKey: string, { scopeGen: _scopeGen, opId, workItemId, id, ...sent }: RowAction): ReplyTo<typeof ROW_ACTION> {
    const done = this.#rowActions.get(`${pageKey} ${opId}`);

    if (done !== undefined) {
      return done;
    }

    const why = this.deps.rowAction(workItemId, { id }, sent);
    const answer = doneOr(why);

    keepLast(this.#rowActions, `${pageKey} ${opId}`, answer);
    return answer;
  }

  /**
   * `pool-action` (`POOL_ACTION`, architecture.md § Web page): one of a pool ticket's row controls (Start, Start with guidance…, Triage again,
   * Snooze…, Unsnooze), for any pool ticket the page lists, since a pool ticket has no conversation to select; rechecked against its row when it
   * runs. 409 with why not. A repeated `opId` answers the first result.
   */
  poolAction(pageKey: string, { opId, ticketId, id, ...sent }: PoolAction): ReplyTo<typeof POOL_ACTION> {
    const done = this.#rowActions.get(`${pageKey} ${opId}`);

    if (done !== undefined) {
      return done;
    }

    const why = this.deps.poolAction(ticketId, { id }, sent);
    const answer = doneOr(why);

    keepLast(this.#rowActions, `${pageKey} ${opId}`, answer);
    return answer;
  }

  /**
   * `row-command` (`ROW_COMMAND`, architecture.md § Web page): Open in VS Code on the page's selected work item, which the server starts VS Code for;
   * refused as `row-action` is. A repeated `opId` answers the first result.
   */
  async rowCommand(pageKey: string, { opId, workItemId }: RowCommand): Promise<ReplyTo<typeof ROW_COMMAND>> {
    const done = this.#rowActions.get(`${pageKey} ${opId}`);

    if (done !== undefined) {
      return done;
    }

    const pending = this.#rowCommands.get(`${pageKey} ${opId}`);

    if (pending !== undefined) {
      return pending;
    }

    // VS Code is waited for until it starts, so a repeat of the opId meanwhile waits for the same answer instead of starting it again.
    const answering = (async () => {
      const why = await this.deps.rowCommand(workItemId);

      return doneOr(why);
    })();

    this.#rowCommands.set(`${pageKey} ${opId}`, answering);

    const answer = await answering.finally(() => this.#rowCommands.delete(`${pageKey} ${opId}`));

    keepLast(this.#rowActions, `${pageKey} ${opId}`, answer);
    return answer;
  }

  /**
   * `row-open` (`ROW_OPEN`, architecture.md § Web page): the installed page's link, opened by the server in the default browser, for any work item or
   * pool ticket the page lists, since its list already holds every row's links; 409 with why not, such as a
   * URL the row no longer holds. A repeated `opId` answers the first result.
   */
  rowOpen(pageKey: string, open: RowOpen): ReplyTo<typeof ROW_OPEN> {
    const done = this.#rowOpens.get(`${pageKey} ${open.opId}`);

    if (done !== undefined) {
      return done;
    }

    const why = this.deps.rowOpen('workItemId' in open ? { workItemId: open.workItemId } : { ticketId: open.ticketId }, open.url);
    const answer: RouteReply<{ opened: true }> = why === null ? { status: 200, body: { opened: true } } : { status: 409, body: { error: why } };

    keepLast(this.#rowOpens, `${pageKey} ${open.opId}`, answer);
    return answer;
  }
}

/** Keeps a row command's answer by its page key and `opId`, the last 100. */
function keepLast<T>(answers: Map<string, T>, key: string, answer: T): void {
  answers.set(key, answer);

  for (const old of [...answers.keys()].slice(0, -100)) {
    answers.delete(old);
  }
}

/** The list rows' routes: a row's controls, a pool ticket's, Open in VS Code and a link opened in the default browser. */
export function workItemActionRoutes(commands: RowCommands): RouteHandler[] {
  return [
    handleWorkItemRoute(ROW_ACTION, async (input, { key }) => commands.rowAction(key, input)),
    handleRoute(POOL_ACTION, async (input, { key }) => commands.poolAction(key, input)),
    handleWorkItemRoute(ROW_COMMAND, async (input, { key }) => commands.rowCommand(key, input)),
    handleRoute(ROW_OPEN, async (input, { key }) => commands.rowOpen(key, input)),
  ];
}
