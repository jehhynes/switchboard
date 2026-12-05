// The Changes and Files tabs (architecture.md § Web page, Changes and Files): two controllers over one repository model, which this feature
// keeps following the page's work item and reads again when the worktree may have changed.
import { ChangesController } from '../changes/changes.js';
import { changesKind } from '../changes/changesTabs.js';
import { FilesController, filesKind } from './files.js';
import { ALL_CHANGES, RepositoryModel } from './repositoryModel.js';
import type { PageFeature } from '../shell/feature.js';
import type { PageState } from '../shell/pageState.js';
import type { TabKind } from '../tabs/tabs.js';
import type { ChangesDeps } from '../changes/changes.js';
import type { DiffModule } from '../diff/types.js';

export interface RepositoryInputs extends Pick<ChangesDeps, 'requests' | 'draw' | 'loadDiff' | 'takePane' | 'markViewed' | 'local' | 'drawDiagrams' | 'quote'> {
  /** The page's key, the work item it shows and its session. */
  page(): Pick<PageState, 'key' | 'scope' | 'session'>;
  /** Shows a kind's tab, as the operator's choice. */
  show(kind: TabKind): void;
  /** A path as a file's head shows it: relative to the session's working folder inside it, else as it is. */
  shownPath(path: string): string;
  /** Says something in the toast. */
  say(text: string): void;
}

const textOrNull = (value: unknown): boolean => value === null || typeof value === 'string';

/** Whether a kept tab set's fields of the Changes and Files tabs are well formed: whether each was open, and the file it was at. */
export const validRepositoryTabs = (set: Readonly<Record<string, unknown>>): boolean => typeof set['changes'] === 'boolean' && textOrNull(set['changesFile']) && typeof set['filesTab'] === 'boolean' && textOrNull(set['filesFile']);

/** The Changes and Files tabs: their kinds, the page's moments they follow, and what the page asks of them by name. */
export function repositoryFeature(inputs: RepositoryInputs) {
  let module: Promise<DiffModule | null> | null = null;
  // The diff viewer's module, loaded once for the diffs and both file views, and tried again after it failed to load.
  const loadDiff = (): Promise<DiffModule | null> => {
    module ??= inputs.loadDiff();
    return module.then((loaded) => {
      if (loaded === null) {
        module = null;
      }

      return loaded;
    });
  };
  const key = () => inputs.page().key;
  const model = new RepositoryModel({ ...inputs, key, listRead: () => changes.listRead(), stale: () => changes.setRange(ALL_CHANGES) });
  const shared = { ...inputs, model, key, loadDiff };
  /** Whether the Changes tab is open only as the column's fallback (`openAsFallback`), so the work item's kept tabs do not open it, and read it, again. */
  let fallback = false;
  /** The tab shown at the last draw (`follow`), null under the phone's list. */
  let shown: string | null = null;
  /** The session the tabs last followed, so another session of the work item, as a turn's end, reads an open tab's list again. */
  let sessionId: string | null = null;
  /** Whether the tabs followed another work item since the last draw (`follow`), whose tabs read anew rather than again. */
  let left = false;
  const changes: ChangesController = new ChangesController({
    ...shared,
    show: () => {
      fallback = false;
      inputs.show(changesTab);
    },
    openDiskFile: (path, line) => files.openDiskFile(path, line),
    workItemId: () => inputs.page().scope?.workItemId ?? null,
  });
  const files: FilesController = new FilesController({
    ...shared,
    show: () => inputs.show(filesTab),
    changes,
    inView: () => document.visibilityState === 'visible' && shown === filesTab.id,
  });
  /**
   * Follows the work item shown (`followed`), as the file tabs do: a reconnect's new page key or scope generation keeps it, and so does a new
   * session of the same work item, as an approval, a retry or a reopen starts; another one drops both tabs and what they read. True when it did.
   */
  const followItem = (): boolean => {
    const { key, scope } = inputs.page();

    if (!model.follow(scope === null || key === null ? null : String(scope.workItemId ?? ''))) {
      return false;
    }

    changes.reset();
    files.reset();
    left = true;
    return true;
  };
  const changesTab: TabKind = changesKind(changes, () => void followItem(), () => {
    followItem();
    changes.openChanges(null);
    fallback = true;
  });
  const filesTab: TabKind = filesKind(files, () => void followItem());
  /** The tab of the two whose view the page shows, if one is. */
  const showing = (): ChangesController | FilesController | null => (changes.inPage() ? changes : files.inPage() ? files : null);
  /** Whether a target is in the Files tab, whose tree and bar have controls of the same names as the Changes tab's. */
  const inFiles = (target: EventTarget | null): boolean => target instanceof Element && target.closest('.diff-view.files-view') !== null;

  const feature = {
    tabs: {
      valid: validRepositoryTabs,
      keep: () => {
        const open = changes.view.tab && !fallback;

        return { changes: open, changesFile: open ? changes.focusPath : null, filesTab: files.open, filesFile: files.open ? (files.file?.path ?? null) : null };
      },
      restore: (set) => {
        // The tabs follow the work item from now on, as the next draw would make them.
        followItem();

        if (set['changes'] === true) {
          changes.openChanges((set['changesFile'] as string | null | undefined) ?? null);
        }

        if (set['filesTab'] === true && typeof set['filesFile'] === 'string') {
          files.openDiskFile(set['filesFile'], null);
        } else if (set['filesTab'] === true) {
          files.openFiles();
        }
      },
    },
    follow: (tab, turnEnded) => {
      const session = inputs.page().session;
      // Another session of the work item can have changed the worktree.
      const moved = sessionId !== null && sessionId !== (session?.id ?? null);

      shown = tab;
      sessionId = session?.id ?? null;

      const changed = followItem() || left;

      left = false;

      if (changed || !(turnEnded || moved)) {
        return;
      }

      if (changes.view.tab) {
        void changes.refresh();
      } else if (files.open) {
        void model.readTree();
      }
    },
    // The file on disk the Files tab shows, read again as the session may have changed it.
    refresh: (poll) => {
      followItem();
      files.refreshFile(poll);
    },
    click: (target) => {
      const link = target.closest<HTMLElement>('[data-action="changes-file"]');

      // A link to a worktree file, in the conversation or a Markdown file's preview, shows the file on disk in the Files tab.
      if (link !== null) {
        const line = Number(link.dataset['line']);

        files.openDiskFile(link.dataset['path'] ?? '', Number.isInteger(line) && line > 0 ? line : null);
        return true;
      }

      return inFiles(target) ? files.click(target) : changes.click(target);
    },
    key: (event) => {
      const taken = inFiles(event.target) ? files.key(event) : changes.key(event);

      if (taken) {
        event.preventDefault();
      }

      return taken;
    },
    event: (_type, _before, data) => {
      // Another device ticked a changed file viewed, or cleared its tick.
      if (data.type === 'viewed') {
        changes.viewedEvent(data);
      }
    },
    // The viewers whose host has left the page end.
    drawn: () => {
      changes.drop();
      files.drop();
    },
  } satisfies PageFeature;

  return {
    ...feature,
    changesKind: changesTab,
    filesKind: filesTab,
    /**
     * Opens a folder a link named, by its real path, in the Files tab's explorer: a folder of the worktree only, which the explorer lists; any
     * other says so in the toast.
     */
    openFolder: (path: string): void => {
      const folder = (inputs.page().scope?.cwd ?? '').replaceAll('\\', '/').replace(/\/$/, '');
      const relative = inputs.shownPath(path);
      const root = folder !== '' && path.replace(/\/$/, '').toLowerCase() === folder.toLowerCase();

      if (!root && relative === path) {
        inputs.say('Only folders in this worktree open in the explorer');
        return;
      }

      files.exploreFolder(root ? '' : relative);
    },
    /** A tab kept through a reconnect reads its list and trees again once the new stream shows the work item, as a new stream reads anew. */
    reconnected: (): void => {
      if (changes.view.tab || files.open) {
        void changes.refresh();
      }
    },
    input: (target: EventTarget | null): boolean => (inFiles(target) ? files.input(target) : changes.input(target)),
    // A press or Escape closes only the shown tab's menus: a hidden tab keeps its own, and Escape goes on to the page.
    pointerDown: (target: EventTarget | null): boolean => showing()?.pointerDown(target) ?? false,
    escape: (): 'files' | 'more' | 'options' | null => showing()?.escape() ?? null,
  };
}
