// The repository slice (architecture.md § Web page, Changes and Files): the conversation's repository, which the Changes and Files tabs share,
// and the reads that fill it: what the list compares and the list read for it, and what the trees read once for both, the stack, the
// worktree's files, its ignored folders, the uncommitted changes and the commits read open. It follows the page's work item; another one drops
// all of it. Only this module writes the slice.
import { read as readRoute } from '../connection/call.js';
import type { RequestDeps } from '../connection/request.js';
import { CHANGES, SEARCH, STACK, TREE } from '@switchboard/protocol/changeRoutes';
import type { ChangesList, SearchData } from '@switchboard/protocol';
import type { Store } from '../shell/store.js';
import { ALL_CHANGES, UNCOMMITTED, PEEKS_KEPT, errorOf, newReads, onlyRange, rangeOf, sameRange } from './repositoryModel.js';
import type { ChangeRange, TreeChoices, TreeReads } from './repositoryModel.js';

export interface Repository {
  /** The conversation followed: the work item shown. */
  readonly for: string | null;
  /** Bumped when the page leaves the conversation or the range changes, so a diff or file read for another range is dropped. */
  readonly rangeGen: number;
  /** What the list compares, every change since the base until the Changes tab picks another; it lasts until the page leaves the conversation. */
  readonly range: ChangeRange;
  /** The list as last read, whether a read is on its way, and why the last one failed. */
  readonly list: ChangesList | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly reads: TreeReads;
}

export interface RepositoryDeps {
  requests: RequestDeps;
  /** The page key, null before the stream's hello. */
  key(): string | null;
  draw(): void;
  /** A list was read: the Changes tab gives its viewer the rows. */
  listRead(): void;
  /** The range's commit is no longer on the branch, as after a rebase: the Changes tab goes back to every change since the base. */
  stale(): void;
  /** Whether a tab's tree has an ignored folder open, which a read of the tree reads again. */
  folderOpen(dir: string): boolean;
}

/** How a file's Viewed tick shows in a list: its rows at `path` and `hash` ticked or not. */
function ticked(list: ChangesList, path: string, hash: string, viewed: boolean): ChangesList {
  return list.rows.some((row) => row.path === path && row.hash === hash && row.viewed !== viewed) ? { ...list, rows: list.rows.map((row) => (row.path === path && row.hash === hash ? { ...row, viewed } : row)) } : list;
}

/**
 * Where a file on disk has a diff, for the Files tab's Diff: the range the diffs show when it ends on disk and changes the file, else the
 * uncommitted changes when they do; null for a file with no change. Read from the lists as they are now, so a list read later offers it.
 */
export function diskDiff(repository: Repository, path: string): ChangeRange | null {
  const changes = (list: ChangesList | null): boolean => list?.rows.some((one) => one.path === path && one.status !== 'D') === true;
  const { list, range } = repository;

  if (list !== null && list.to === 'worktree' && changes(list)) {
    return range;
  }

  // An uncommitted change is in every range to disk too, so before the Changes tab reads its list its range to disk is kept.
  return !changes(repository.reads.uncommitted) ? null : list === null && range.to === 'worktree' ? range : UNCOMMITTED;
}

/** What a tree search answered: the results, why it failed, or nothing, for a newer search on the server, whose answer comes. */
export type SearchAnswer = { readonly found: SearchData } | { readonly error: string } | null;

/** Adds the repository slice to the store and gives its selector and the reads that fill it. */
export function repository(store: Store, deps: RepositoryDeps) {
  const slice = store.own<'repository', Repository>('repository', { for: null, rangeGen: 0, range: ALL_CHANGES, list: null, loading: false, error: null, reads: newReads() });
  const update = (change: Partial<Repository>): void => slice.set({ ...slice.get(), ...change });
  const reads = (change: Partial<TreeReads>): void => update({ reads: { ...slice.get().reads, ...change } });
  /** Bumped when the page leaves the conversation, so a tree read for the one it left is dropped. */
  let generation = 0;
  let listReads = 0;
  /** Bumped by each tree read, so an older read answering after a newer one is dropped. */
  let treeReads = 0;
  /** The latest read of each ignored folder, by its path, so an older answer is dropped. */
  const ignoredReads = new Map<string, number>();
  let stackRetry: ReturnType<typeof setTimeout> | null = null;

  /** Reads the list for the range; an answer for a range or conversation the page has left since is dropped. */
  const readList = async (): Promise<void> => {
    const key = deps.key();

    if (key === null) {
      return;
    }

    const reading = ++listReads;

    update({ loading: true });
    deps.draw();

    const answered = await readRoute(deps.requests, CHANGES, key, onlyRange(slice.get().range));

    if (reading !== listReads) {
      return;
    }

    update({ loading: false });

    // The chosen commit is no longer on the branch, as after a rebase: the list falls back to every change since the base.
    if ('failed' in answered && answered.failed.body['stale'] === true && !sameRange(slice.get().range, ALL_CHANGES)) {
      deps.stale();
      return;
    }

    if ('value' in answered) {
      const list = answered.value;

      update({ error: null, list, ...(sameRange(rangeOf(list), UNCOMMITTED) ? { reads: { ...slice.get().reads, uncommitted: list } } : {}) });
      deps.listRead();
    } else {
      update({ error: errorOf(answered) });
    }

    deps.draw();
  };

  /**
   * Reads the tree's answers: the stack, the worktree's files and the uncommitted changes, each kept apart from the list the diffs show, so
   * choosing a commit changes only that list. `force`, from Refresh, reads the stack past its caches. A stack whose GitHub phase had not ended
   * is read once more after the deadline.
   */
  const readTree = async (force = false, retry = false): Promise<void> => {
    const key = deps.key();
    const gen = generation;
    // A retry of the stack alone does not make an earlier full read stale.
    const order = retry ? treeReads : ++treeReads;

    if (key === null) {
      return;
    }

    // The list shown is the uncommitted one, which its own read keeps as the tree's.
    const shown = slice.get().list;
    const uncommittedShown = shown !== null && sameRange(rangeOf(shown), UNCOMMITTED);
    const [stack, tree, uncommitted] = await Promise.all([
      readRoute(deps.requests, STACK, key, force ? { refresh: '1' } : {}),
      retry ? null : readRoute(deps.requests, TREE, key, {}),
      retry || uncommittedShown ? null : readRoute(deps.requests, CHANGES, key, { from: UNCOMMITTED.from, to: UNCOMMITTED.to }),
    ]);

    // An answer for a conversation the page has left, or one a newer read overtook, is dropped.
    if (gen !== generation || order !== treeReads) {
      return;
    }

    if ('value' in stack) {
      reads({ stack: stack.value, stackError: null });

      if (stack.value.pending && !retry) {
        stackRetry = setTimeout(() => {
          stackRetry = null;
          void readTree(false, true);
        }, 3_500);
      }
    } else {
      reads({ stackError: errorOf(stack) });
    }

    if (tree !== null && 'value' in tree) {
      // The ignored folders read so far are read again, as the worktree's files were; a closed one is read when it opens.
      const again = [...slice.get().reads.ignored.keys()];

      reads({ tree: tree.value, ignored: new Map() });

      for (const dir of again.filter((one) => deps.folderOpen(one))) {
        void readIgnored(dir);
      }
    }

    if (uncommitted !== null && 'value' in uncommitted) {
      reads({ uncommitted: uncommitted.value });
    }

    deps.draw();
  };

  /** Reads an ignored folder's entries when it is opened in the tree, as VS Code's Explorer reads a folder only when it is opened. */
  const readIgnored = async (dir: string): Promise<void> => {
    const key = deps.key();
    const gen = generation;

    if (key === null) {
      return;
    }

    // Only the newest read of a folder is kept, so an older answer arriving after Refresh's read does not replace it.
    const read = (ignoredReads.get(dir) ?? 0) + 1;
    const folders = (change: (map: Map<string, readonly string[] | { readonly error: string } | 'loading'>) => void): void => {
      const next = new Map(slice.get().reads.ignored);

      change(next);
      reads({ ignored: next });
    };

    ignoredReads.set(dir, read);
    folders((map) => map.set(dir, 'loading'));

    const answered = await readRoute(deps.requests, TREE, key, { dir });
    const answer: readonly string[] | { error: string } = 'value' in answered ? answered.value.ignored : { error: errorOf(answered) };

    if (gen === generation && ignoredReads.get(dir) === read && slice.get().reads.ignored.get(dir) === 'loading') {
      folders((map) => map.set(dir, answer));
      deps.draw();
    }
  };

  return {
    get: slice.get,
    subscribe: slice.subscribe,
    readList,
    readTree,
    readIgnored,

    /** Follows the page's work item: another one drops the list, the range and the trees' reads; true when it did. */
    follow(id: string | null): boolean {
      if (id === slice.get().for) {
        return false;
      }

      generation++;
      listReads++;

      if (stackRetry !== null) {
        clearTimeout(stackRetry);
        stackRetry = null;
      }

      slice.set({ for: id, rangeGen: slice.get().rangeGen + 1, range: ALL_CHANGES, list: null, loading: false, error: null, reads: newReads() });
      return true;
    },

    /** Compares another range: the list read for the one before is dropped, and so are the diff and file reads on their way. */
    setRange(range: ChangeRange): void {
      listReads++;
      update({ range, rangeGen: slice.get().rangeGen + 1, list: null, error: null });
    },

    /** Says why something the tabs asked of the server failed, where the list's error shows. */
    fail(error: string): void {
      update({ error });
    },

    /**
     * Shows a file ticked viewed at `hash`, or its tick cleared: in the list the diffs show, and in the uncommitted changes the tree shows,
     * as `where` says. The list to disk keeps its ticks with the uncommitted list's, so both show a tick of either.
     */
    tick(path: string, hash: string, viewed: boolean, where: { list: boolean; uncommitted: boolean }): void {
      const now = slice.get();
      const tickIn = (list: ChangesList | null, here: boolean): ChangesList | null => (list === null || !here ? list : ticked(list, path, hash, viewed));

      // The uncommitted changes shown are the tree's too: one list, ticked once.
      if (now.list !== null && now.list === now.reads.uncommitted) {
        const both = tickIn(now.list, where.list || where.uncommitted);

        update({ list: both, reads: { ...now.reads, uncommitted: both } });
        return;
      }

      update({ list: tickIn(now.list, where.list), reads: { ...now.reads, uncommitted: tickIn(now.reads.uncommitted, where.uncommitted) } });
    },

    /**
     * A diff or file read answered that the range's commit is no longer on the branch: unless the page has moved on since the read began
     * (`rangeGen` as it was then), the list goes back to every change since the base, as a list read does. True when it did.
     */
    staleBack(body: Record<string, unknown>, rangeGen: number): boolean {
      if (body['stale'] !== true || rangeGen !== slice.get().rangeGen || sameRange(slice.get().range, ALL_CHANGES)) {
        return false;
      }

      deps.stale();
      return true;
    },

    /** Reads an expanded commit's own changes, for its files in the tree, without making them the list the diffs show; the last {@link PEEKS_KEPT} are kept. */
    async peek(sha: string, parent: string): Promise<void> {
      const key = deps.key();
      const gen = generation;

      if (key === null) {
        return;
      }

      const peeks = new Map(slice.get().reads.peeks);

      peeks.delete(sha);
      peeks.set(sha, 'loading');

      while (peeks.size > PEEKS_KEPT) {
        peeks.delete(peeks.keys().next().value!);
      }

      reads({ peeks });

      const answered = await readRoute(deps.requests, CHANGES, key, { from: parent, to: sha });
      const answer: ChangesList | { error: string } = 'value' in answered ? answered.value : { error: errorOf(answered) };

      if (gen === generation && slice.get().reads.peeks.has(sha)) {
        reads({ peeks: new Map(slice.get().reads.peeks).set(sha, answer) });
        deps.draw();
      }
    },

    /** Runs the search route for a tree's box text and options, numbered `gen`; null when the page has left the conversation meanwhile. */
    async search(choices: TreeChoices, gen: number): Promise<SearchAnswer | 'left'> {
      const key = deps.key();
      const treeGen = generation;
      const flag = (on: boolean) => (on ? '1' : '0');

      if (key === null) {
        return 'left';
      }

      const answered = await readRoute(deps.requests, SEARCH, key, { gen: String(gen), q: choices.query.trim(), case: flag(choices.matchCase), word: flag(choices.word), regex: flag(choices.regex) });

      if (generation !== treeGen) {
        return 'left';
      }

      // A 409 is a newer search's on the server, whose answer comes; any other failure, the server's or none, says why.
      return 'value' in answered ? { found: answered.value } : 'failed' in answered && answered.failed.status === 409 ? null : { error: errorOf(answered) };
    },
  };
}

export type RepositorySlice = ReturnType<typeof repository>;
