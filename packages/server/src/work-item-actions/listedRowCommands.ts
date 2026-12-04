import type { FlowEvent, LogLevel } from '@switchboard/core';
import { REFUSAL } from '@switchboard/core/route';
import { windowOf } from '../access/workspaces.js';
import type { Launcher, WorkspaceNotWritten } from '../launch.js';
import { actionRowOf, listedRow } from '../read-model/readModel.js';
import type { ReadModel } from '../read-model/readModel.js';
import type { RowTarget } from '../read-model/rowTarget.js';
import type { Snapshot } from '../read-model/snapshot.js';
import { parseAction } from './operatorEvents.js';
import { OPEN_IN_VSCODE, rowOpenUrl } from './pageOpens.js';
import { RowCommands } from './rowCommands.js';
import type { RowCommandsDeps } from './rowCommands.js';
import { runAction } from './workActions.js';
import type { PageActionExtra, WorkActions } from './workActions.js';

interface ListedRowCommandsDeps {
  pageScopes: RowCommandsDeps['pageScopes'];
  views(): { model: Pick<ReadModel, 'groups'>; snapshot: Pick<Snapshot, 'workItems' | 'pool'> };
  workActions: WorkActions;
  send(event: FlowEvent): string | null;
  launch: Pick<Launcher, 'openCode' | 'openUrl'>;
  windows: string;
  readPaste(file: string): Promise<string>;
  log(line: string, level?: LogLevel): void;
}

/** The page's row commands, checked against the current list. */
export function listedRowCommands({ pageScopes, views, workActions, send, launch, windows, readPaste, log }: ListedRowCommandsDeps): RowCommands {
  /** Runs the action on the current row. Uses `gone` if the row is missing and `cannot` if parsing rejects the event before dispatch. */
  const runListed = (target: RowTarget, id: string, extra: PageActionExtra, gone: string, cannot: string) => {
    const { model, snapshot } = views();
    const row = actionRowOf(model, snapshot, target);

    return row === null ? { error: gone, code: REFUSAL.notOffered } : runAction(workActions, row, id, extra, { send: (event) => {
      const parsed = parseAction(event);

      return parsed === null ? cannot : send(parsed);
    } });
  };
  // The list rows' commands from the page (architecture.md § Web page).
  return new RowCommands({
    pageScopes,
    // The page's row actions run the registered work item actions, rechecked against the row as it is now (architecture.md § Web page).
    rowAction: (workItemId, name, extra) => runListed({ workItemId }, name.id, extra, 'This work item is no longer in the list.', 'This work item can no longer do that.'),
    // A drag of a Ready for review row on the page, which moves it within Ready for review (PRD R73).
    rowMove: (workItemId, after) => {
      const review = views().model.groups.find((group) => group.key === 'review')?.rows ?? [];

      if (!review.some((row) => row.workItemId === workItemId) || (after !== null && !review.some((row) => row.workItemId === after))) {
        return 'The work item is not in Ready for review.';
      }

      return send({ type: 'move', workItemId, after });
    },
    // A pool ticket's actions, which the page runs from its row's menu, rechecked against the row as it is now (architecture.md § Web page).
    poolAction: (ticketId, name, extra) => runListed({ ticketId }, name.id, extra, 'The ticket is no longer in the pool.', 'The ticket no longer offers this.'),
    // The page's Open in VS Code, which starts VS Code on the row's workspace file or folder (architecture.md § Web page).
    async rowCommand(workItemId) {
      const { model, snapshot } = views();
      const item = listedRow(model, { workItemId }) === null ? undefined : snapshot.workItems.find((one) => one.id === workItemId);
      const window = item === undefined ? null : windowOf(item, windows);

      if (item === undefined || window?.file == null) {
        return item === undefined ? 'This work item is no longer in the list.' : 'This work item can no longer do that.';
      }

      let failure: void | WorkspaceNotWritten;

      try {
        failure = await launch.openCode(window);
      } catch (error) {
        return `VS Code did not start: ${(error as Error).message}`;
      }

      if (failure !== undefined) {
        log(`workspace file ${window.file} not written: ${String(failure.cause)}`, 'warn');
        return failure.message;
      }

      log(`page: ${OPEN_IN_VSCODE} for work item ${workItemId} in ${window.file}`);
      return null;
    },
    // The installed page's link, opened in the default browser only when its row holds it now (architecture.md § Web page).
    rowOpen: (listed, url) => {
      const row = listedRow(views().model, listed);
      const target = row === null ? null : rowOpenUrl(row, url);

      if (target === null) {
        return row === null ? 'This work item is no longer in the list.' : 'This work item no longer links to this.';
      }

      try {
        launch.openUrl(target);
        return null;
      } catch (error) {
        return `The browser did not open ${url}: ${(error as Error).message}`;
      }
    },
    rowPaste: async (workItemId, label) => {
      const { model, snapshot } = views();
      const paste = listedRow(model, { workItemId })?.pastes.includes(label) === true ? snapshot.workItems.find((item) => item.id === workItemId)?.pastes.find((one) => one.label === label) : undefined;

      return paste === undefined ? null : readPaste(paste.file);
    },
  });
}
