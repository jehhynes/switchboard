// The list rows' commands from the web page (architecture.md § Web page): a row's controls, a pool ticket's controls, a drag in Ready for
// review, Open in VS Code, a link opened in the default browser and Copy's drafted text.
import type { ControlName, PoolAction, RowAction, RowCommand, RowControl, RowMove, RowOpen, RowPaste } from '@switchboard/core/rowRoutes';
import type { POOL_ACTION, ROW_ACTION, ROW_COMMAND, ROW_MOVE, ROW_OPEN, ROW_PASTE } from '@switchboard/core/rowRoutes';
import { outOfScope } from '../access/pageScopes.js';
import type { PageScopes } from '../access/pageScopes.js';
import type { PageActionExtra } from '../access/page.js';
import { refusal } from '../conversation/conversation.js';
import { doneOr } from '../routes/server.js';
import type { ReplyTo, RouteReply, Why } from '../routes/server.js';

export interface RowCommandsDeps {
  pageScopes: Pick<PageScopes, 'isPage' | 'scope'>;
  /**
   * Runs one of the page's row actions (`PAGE_ACTIONS`) on a work item, named by its ID or an older page's label, after checking that its list
   * row still offers it: why not, with `not-offered` when it does not, or null (architecture.md § Web page).
   */
  rowAction?(workItemId: number, name: ControlName, extra: PageActionExtra): Why;
  /** A drafted text of a work item's row that Copy offers, by its label; null when the row offers none by that label. */
  rowPaste?(workItemId: number, label: string): Promise<string | null>;
  /** Runs the page's Open in VS Code for a work item's row by its label, after checking its row offers it now: why not, or null. */
  rowCommand?(workItemId: number, label: string): Promise<string | null>;
  /**
   * Opens a row's ticket URL or link in the default browser, the row named by its list key (`item:<id>` or a pool ticket's `ticket:<id>`), after
   * checking that it holds the URL now: why not, or null.
   */
  rowOpen?(rowKey: string, url: string): string | null;
  /** Runs one of a pool ticket's row controls, named as `rowAction`'s are, after checking that its list row still offers it: why not, or null. */
  poolAction?(ticketId: number, name: ControlName, extra: PageActionExtra): Why;
  /** Places a Ready for review work item after `after`, or first when null, as a drag in the list does (PRD R73): why not, or null. */
  rowMove?(workItemId: number, after: number | null): string | null;
}

/** The page's row commands, each refused outside the page's scope and run once per page key and `opId`. */
export class RowCommands {
  constructor(private readonly deps: RowCommandsDeps) {}

  /** The 403 for a request outside the page's scope, saying which fact failed (`outOfScope`). */
  #outside(window: unknown): { status: 403; body: { error: string } } {
    const known = typeof window === 'string' && this.deps.pageScopes.isPage(window);

    return outOfScope(known, known ? this.deps.pageScopes.scope(window as string) : null);
  }

  /** Each row command's answer, by page key and `opId`, so a retried one runs once; the last 100. */
  readonly #rowActions = new Map<string, RouteReply<{ done: true }>>();
  /** Each `row-open` answer, kept as `#rowActions` are. */
  readonly #rowOpens = new Map<string, RouteReply<{ opened: true }>>();
  /** Open in VS Code answers still waiting for VS Code to start, by page key and opId. */
  readonly #rowCommands = new Map<string, Promise<RouteReply<{ done: true }>>>();

  /**
   * `row-action` (`ROW_ACTION`, architecture.md § Web page): one of the hub's row controls on the page's selected work item, named by its ID,
   * rechecked against its row when it runs. 403 for a key that is not a page's or another work item, 409 for a stale `scopeGen` and with the
   * refusal, such as a control the row no longer offers.
   */
  rowAction(window: string, { scopeGen, opId, workItemId, ...control }: RowAction): ReplyTo<typeof ROW_ACTION> {
    const scope = this.deps.pageScopes.isPage(window) ? this.deps.pageScopes.scope(window) : null;

    if (scope === null || scope.workItemId !== workItemId) {
      return this.#outside(window);
    }

    const refused = refusal({ known: this.deps.pageScopes.isPage(window), scope }, scopeGen, null);

    if (refused !== null) {
      return refused;
    }

    const done = this.#rowActions.get(`${window} ${opId}`);

    if (done !== undefined) {
      return done;
    }

    const why = this.deps.rowAction === undefined ? 'This hub runs no actions from the page.' : this.deps.rowAction(workItemId, nameOf(control), controlExtra(control));
    const answer = doneOr(why);

    keepLast(this.#rowActions, `${window} ${opId}`, answer);
    return answer;
  }

  /**
   * `pool-action` (`POOL_ACTION`, architecture.md § Web page): one of a pool ticket's row controls (Start, Start with guidance…, Triage again,
   * Snooze…, Unsnooze), for any pool ticket the page lists, since a pool ticket has no conversation to select; rechecked against its row when it
   * runs. 403 for a key that is not a page's, 409 with why not. A repeated `opId` answers the first result.
   */
  poolAction(window: string, { opId, ticketId, ...control }: PoolAction): ReplyTo<typeof POOL_ACTION> {
    if (!this.deps.pageScopes.isPage(window)) {
      return this.#outside(window);
    }

    const done = this.#rowActions.get(`${window} ${opId}`);

    if (done !== undefined) {
      return done;
    }

    const why = this.deps.poolAction === undefined ? 'This hub runs no actions from the page.' : this.deps.poolAction(ticketId, nameOf(control), controlExtra(control));
    const answer = doneOr(why);

    keepLast(this.#rowActions, `${window} ${opId}`, answer);
    return answer;
  }

  /**
   * `row-move` (`ROW_MOVE`, architecture.md § Web page): a drag of a Ready for review row to after the work item `after`, or first when null
   * (PRD R73), for any row the page lists, since a drag selects no row. 403 for a key that is not a page's, 409 with why not. A repeated `opId`
   * answers the first result.
   */
  rowMove(window: string, { opId, workItemId, after }: RowMove): ReplyTo<typeof ROW_MOVE> {
    if (!this.deps.pageScopes.isPage(window)) {
      return this.#outside(window);
    }

    const done = this.#rowActions.get(`${window} ${opId}`);

    if (done !== undefined) {
      return done;
    }

    const why = this.deps.rowMove === undefined ? 'This hub runs no actions from the page.' : this.deps.rowMove(workItemId, after);
    const answer = doneOr(why);

    keepLast(this.#rowActions, `${window} ${opId}`, answer);
    return answer;
  }

  /**
   * `row-command` (`ROW_COMMAND`, architecture.md § Web page): Open in VS Code on the page's selected work item, which the hub starts VS Code for;
   * refused as `row-action` is. A repeated `opId` answers the first result.
   */
  async rowCommand(window: string, { scopeGen, opId, workItemId, label }: RowCommand): Promise<ReplyTo<typeof ROW_COMMAND>> {
    const scope = this.deps.pageScopes.isPage(window) ? this.deps.pageScopes.scope(window) : null;

    if (scope === null || scope.workItemId !== workItemId) {
      return this.#outside(window);
    }

    const refused = refusal({ known: this.deps.pageScopes.isPage(window), scope }, scopeGen, null);

    if (refused !== null) {
      return refused;
    }

    const done = this.#rowActions.get(`${window} ${opId}`);

    if (done !== undefined) {
      return done;
    }

    const pending = this.#rowCommands.get(`${window} ${opId}`);

    if (pending !== undefined) {
      return pending;
    }

    // VS Code is waited for until it starts, so a repeat of the opId meanwhile waits for the same answer instead of starting it again.
    const answering = (async () => {
      const why = this.deps.rowCommand === undefined ? 'This hub opens no VS Code window for the page.' : await this.deps.rowCommand!(workItemId, label);

      return doneOr(why);
    })();

    this.#rowCommands.set(`${window} ${opId}`, answering);

    const answer = await answering.finally(() => this.#rowCommands.delete(`${window} ${opId}`));

    keepLast(this.#rowActions, `${window} ${opId}`, answer);
    return answer;
  }

  /**
   * `row-open` (`ROW_OPEN`, architecture.md § Web page): the installed page's link, opened by the hub in the default browser, for any work item or
   * pool ticket the page lists, since its list already holds every row's links; 403 for a key that is not a page's, 409 with why not, such as a
   * URL the row no longer holds. A repeated `opId` answers the first result.
   */
  rowOpen(window: string, open: RowOpen): ReplyTo<typeof ROW_OPEN> {
    if (!this.deps.pageScopes.isPage(window)) {
      return this.#outside(window);
    }

    const done = this.#rowOpens.get(`${window} ${open.opId}`);

    if (done !== undefined) {
      return done;
    }

    const why = this.deps.rowOpen === undefined ? 'This hub opens no links for the page.' : this.deps.rowOpen('workItemId' in open ? `item:${open.workItemId}` : `ticket:${open.ticketId}`, open.url);
    const answer: RouteReply<{ opened: true }> = why === null ? { status: 200, body: { opened: true } } : { status: 409, body: { error: why } };

    keepLast(this.#rowOpens, `${window} ${open.opId}`, answer);
    return answer;
  }

  /** `row-paste` (`ROW_PASTE`): the drafted text Copy offers on the page's selected work item, as `{text}`; it only reads. */
  async rowPaste(window: string, { scopeGen, workItemId, label }: RowPaste): Promise<ReplyTo<typeof ROW_PASTE>> {
    const scope = this.deps.pageScopes.isPage(window) ? this.deps.pageScopes.scope(window) : null;

    if (scope === null || scope.workItemId !== workItemId) {
      return this.#outside(window);
    }

    const refused = refusal({ known: this.deps.pageScopes.isPage(window), scope }, scopeGen, null);

    if (refused !== null) {
      return refused;
    }

    let read: { text: string | null } | { error: string };

    try {
      read = { text: (await this.deps.rowPaste?.(workItemId, label)) ?? null };
    } catch (error) {
      read = { error: `${label} could not be read: ${(error as Error).message}` };
    }

    // The page can select another work item or close while the draft is read.
    const now = this.deps.pageScopes.isPage(window) ? this.deps.pageScopes.scope(window) : null;
    const moved = refusal({ known: this.deps.pageScopes.isPage(window), scope: now }, scopeGen, null);

    if (moved !== null) {
      return moved;
    }

    if ('error' in read) {
      return { status: 409, body: { error: read.error } };
    }

    return read.text === null ? { status: 409, body: { error: `The work item has no draft named ${label}.` } } : { status: 200, body: { text: read.text } };
  }
}

/** The control a `row-action` or `pool-action` body names: by its ID, else an older page's label. */
function nameOf(control: ControlName): ControlName {
  return 'id' in control ? { id: control.id } : { label: control.label };
}

/** What a row control sends on: left-out fields as null, and a Snooze comment trimmed, or null when blank. */
function controlExtra({ until, comment, text, choice }: RowControl): PageActionExtra {
  return { until: until ?? null, comment: typeof comment === 'string' && comment.trim() !== '' ? comment.trim() : null, text: text ?? null, choice: choice ?? null };
}

/** Keeps a row command's answer by its page key and `opId`, the last 100. */
function keepLast<T>(answers: Map<string, T>, key: string, answer: T): void {
  answers.set(key, answer);

  for (const old of [...answers.keys()].slice(0, -100)) {
    answers.delete(old);
  }
}
