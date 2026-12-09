// The Changes tab's Viewed ticks (PRD R118, architecture.md § Web page, Diffs): ticking a file viewed or clearing its tick, from a diff, the Go
// to menu, the v key or the tree, posted to the server one post at a time per file; another device's ticks from the `viewed` event; and the
// file collapsing for its tick and expanding when the tick goes. The ticks show in the repository slice and the collapses in the `changes`
// slice, through their owners' commands.
import { tickRange } from './rangeModel.js';
import type { ChangesSlice } from './changesSlice.js';
import { UNCOMMITTED, rangeOf } from '../files/repositoryModel.js';
import type { ChangeRange } from '../files/repositoryModel.js';
import type { RepositorySlice } from '../files/repository.js';
import type { Called } from '../connection/call.js';
import type { Viewed } from '@switchboard/shared/routes/pageEvents';
import type { ViewedTick } from '@switchboard/shared/routes/changeRoutes';

export interface ViewedTicksDeps {
  repository: RepositorySlice;
  changes: Pick<ChangesSlice, 'get' | 'tickCollapse' | 'setCollapsed' | 'remoteTick' | 'refresh'>;
  /** The work item the page shows, which a `viewed` event must name. */
  workItemId(): number | null;
  /** The page key and scope generation the page shows, which a tick is posted with. */
  scope(): TickScope;
  /** Ticks a file viewed, or clears its tick, for the conversation the page key showed at `scopeGen`. */
  markViewed(tick: Omit<ViewedTick, 'opId'> & { pageKey: string | null }): Promise<Called<{ path: string; hash: string; viewed: boolean }>>;
}

/** The page key and scope generation a tick was clicked under; a new stream's key numbers its scope generations anew. */
interface TickScope {
  pageKey: string | null;
  scopeGen: number;
}

/** The Viewed ticks of the Changes tab's files and of the tree's uncommitted files. */
export function viewedTicks(deps: ViewedTicksDeps) {
  const { repository, changes } = deps;
  /**
   * The ticks being posted, by the server's tick they set: the work item's, the file's content and, for a list to a commit, its range; every
   * list to disk shares one tick, so the tree's tick and a diff's of the same file post one after the other. Each holds the last click's
   * choice and the page key and scope generation it was clicked under.
   */
  const ticking = new Map<string, { viewed: boolean } & TickScope>();

  /**
   * Posts a file's tick, one post at a time per server tick, the last click's choice sent with the page key and scope generation it was clicked
   * under once the post on its way answers, so the server ends where the page shows; `range` is the range the row was shown in, kept for every
   * post, even after another range is chosen meanwhile. A refusal shows the tick as it was, says why and reads again (`refused`), unless a click
   * under a later key or scope generation is still to post.
   */
  const post = async (path: string, hash: string, range: ChangeRange, want: boolean, refused: (sent: boolean, error: string) => void): Promise<void> => {
    const { pageKey, scopeGen } = deps.scope();
    const id = `${repository.get().for ?? ''} ${range.to === 'worktree' ? 'worktree' : `${range.from}..${range.to}`} ${hash} ${path}`;
    const running = ticking.get(id);

    if (running !== undefined) {
      Object.assign(running, { viewed: want, pageKey, scopeGen });
      return;
    }

    const tick = { viewed: want, pageKey, scopeGen };
    const sameScope = (sent: TickScope): boolean => tick.pageKey === sent.pageKey && tick.scopeGen === sent.scopeGen;

    ticking.set(id, tick);

    try {
      for (let sent: typeof tick | null = null; sent === null || tick.viewed !== sent.viewed || !sameScope(sent); ) {
        sent = { ...tick };

        const answer = await deps.markViewed({ pageKey: sent.pageKey, scopeGen: sent.scopeGen, path, hash, viewed: sent.viewed, from: range.from, to: range.to });

        if ('failed' in answer && sameScope(sent)) {
          refused(sent.viewed, String(answer.failed.body['error'] ?? `Switchboard could not load this (status ${answer.failed.status}). Try again.`));
          return;
        }
      }
    } finally {
      ticking.delete(id);
    }
  };

  /**
   * Ticks a file viewed at the content the page shows, or clears its tick, in the server, for every device; a file that changed since is read again
   * rather than ticked.
   */
  const toggle = async (path: string, posted?: ChangeRange): Promise<void> => {
    const list = repository.get().list;
    const row = list?.rows.find((one) => one.path === path);

    if (list === null || row === undefined) {
      return;
    }

    const viewed = row.viewed !== true;
    const gen = repository.get().rangeGen;

    // Collapsed before the tick shows, so the diffs still have the file where it was when they look for it at the top.
    changes.tickCollapse(path, viewed);
    // A list to disk keeps its ticks with the uncommitted list's, so the tree's tick follows.
    repository.tick(path, row.hash, viewed, { list: true, uncommitted: list.to === 'worktree' });

    await post(path, row.hash, posted ?? rangeOf(list), viewed, (sent, error) => {
      // A refusal after another range or work item was chosen leaves the list shown now as it is.
      if (gen !== repository.get().rangeGen) {
        return;
      }

      repository.tick(path, row.hash, !sent, { list: true, uncommitted: list.to === 'worktree' });
      changes.setCollapsed(path, !sent, true);
      repository.fail(error);
      void changes.refresh();
    });
  };

  return {
    toggle,

    /** Ticks an uncommitted file viewed from the tree, or clears its tick: the tick is the one the list to disk shows, so both follow it. */
    async tickUncommitted(path: string): Promise<void> {
      const row = repository.get().reads.uncommitted?.rows.find((one) => one.path === path);
      const list = repository.get().list;

      if (row === undefined) {
        return;
      }

      // A file the diffs show at this content is ticked as its diff's tick is, collapsing it and taking back a refusal there too.
      if (list !== null && list.to === 'worktree' && list.rows.some((one) => one.path === path && one.hash === row.hash)) {
        await toggle(path, UNCOMMITTED);
        return;
      }

      const viewed = row.viewed !== true;
      const item = repository.get().for;

      repository.tick(path, row.hash, viewed, { list: false, uncommitted: true });
      await post(path, row.hash, UNCOMMITTED, viewed, (sent, error) => {
        // A refusal after the page left the work item leaves the work item shown now as it is.
        if (item !== repository.get().for) {
          return;
        }

        repository.tick(path, row.hash, !sent, { list: false, uncommitted: true });
        repository.fail(error);
        void repository.readTree();
      });
    },

    /**
     * A list was read: a file collapsed for its tick expands once the tick is gone, as when the file changed since it was ticked, and another
     * device's tick still waiting for the diffs goes with it.
     */
    listRead(): void {
      const list = repository.get().list;
      const gone = (path: string): boolean => list?.rows.find((one) => one.path === path)?.viewed !== true;

      for (const path of [...changes.get().viewedCollapsed].filter(gone)) {
        changes.setCollapsed(path, false);
      }

      for (const path of [...changes.get().remoteTicks].filter(gone)) {
        changes.remoteTick(path, false);
      }
    },

    /** Another device ticked a file or cleared its tick: the list follows it while the file's content is the one ticked. */
    viewedEvent(data: Viewed): void {
      const ours = data['workItemId'] === deps.workItemId() && typeof data['viewed'] === 'boolean';
      const uncommitted = repository.get().reads.uncommitted;

      if (ours && (data['range'] ?? '') === '' && uncommitted?.rows.some((one) => one.path === data['path'] && one.hash === data['hash'])) {
        repository.tick(data['path'], data['hash'], data['viewed'], { list: false, uncommitted: true });
      }

      const list = repository.get().list;
      const row = ours && list !== null && (data['range'] ?? '') === tickRange(list) ? list.rows.find((one) => one.path === data['path'] && one.hash === data['hash']) : undefined;

      if (row !== undefined) {
        repository.tick(row.path, row.hash, data['viewed'], { list: true, uncommitted: false });

        if (!data['viewed'] && changes.get().viewedCollapsed.has(row.path)) {
          // A file collapsed for its tick opens when another device clears it.
          changes.setCollapsed(row.path, false);
        } else {
          // A tick collapses the file only while it is off screen, so nothing is pulled from under the reader, which the diffs decide.
          changes.remoteTick(row.path, data['viewed']);
        }

      }
    },
  };
}

export type ViewedTicks = ReturnType<typeof viewedTicks>;
