// The Changes tab's view in its pane (PRD R118, architecture.md § Web page, Changes tab): its tree, its bar with the list's counts, toggles and
// menus, and every changed file's diff in one scrolling view, drawn by the diff viewer the page loads on first use; it draws the `changes`
// slice (changesSlice.ts) and its controls run that slice's commands.
import type { VNode } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { ChangesBar, ChangesBarHandlersContext, Chevron, DiffTools, emptyNote } from './changes.js';
import type { ChangesBarHandlers, DiffToolHandlers } from './changes.js';
import { ChangesTreeHandlersContext, ChangesTreeView } from './changesTree.js';
import { usesCommitterDate } from './commitDate.js';
import type { ChangesSlice } from './changesSlice.js';
import { FileToggle, RepositoryFileHead } from '../files/repositoryFileView.js';
import { RepositoryPane, pinnedIn, shownIn } from '../files/repositoryPane.js';
import type { PanePorts, Shown } from '../files/repositoryPane.js';
import { UNCOMMITTED } from '../files/repositoryModel.js';
import { storedLayout } from '../files/wrapPreference.js';
import { mount } from '../shell/island.js';
import { useSlice } from '../shell/store.js';

/** The view's host, where the diff viewer draws, in the pane. */
const hostIn = (pane: HTMLElement): HTMLElement | null => pane.querySelector<HTMLElement>(':scope > .diff-view:not(.files-view) > .diff-host');

export function ChangesPane({ pane, changes, ports }: { pane: HTMLElement; changes: ChangesSlice; ports: PanePorts }): VNode {
  const view = useSlice(changes);
  const repository = useSlice(changes.repository);
  /** Whether the diff viewer's module is loading for this view, and whether it could not load: said at the next draw, tried again at the one after. */
  const loading = useRef(false);
  const failed = useRef<'failed' | 'said' | null>(null);
  /** The host the viewer was mounted on, which ends with the view. */
  const mounted = useRef<HTMLElement | null>(null);
  const list = repository.list;
  const host = hostIn(pane);
  const tools: DiffToolHandlers = { quote: changes.quote, file: changes.showOnDisk, viewed: (path) => void changes.toggleViewed(path) };

  /** Draws a file's header elements: its Viewed tick and tools after its counts, and its chevron before its name. */
  const header = (path: string, meta: HTMLElement | null, prefix: HTMLElement | null): void => {
    const now = changes.get();
    const shown = changes.repository.get();

    if (meta !== null) {
      mount(meta, <DiffTools row={shown.list?.rows.find((one) => one.path === path)} quote={now.selection?.in === 'diff' && now.selection.path === path} disk={shown.range.to === 'worktree'} handlers={tools} />);
    }

    if (prefix !== null) {
      mount(prefix, <Chevron path={path} collapsed={now.collapsed.has(path)} onClick={() => changes.toggleCollapsed(path)} />);
    }
  };

  // Every row's diff in one view, mounted once the viewer's module loads and the list has rows, and kept until the view leaves the page.
  useLayoutEffect(() => {
    const element = hostIn(pane);

    if (element === null || changes.mountedOn(element) || loading.current || list === null || list.rows.length === 0) {
      return;
    }

    if (failed.current === 'failed') {
      failed.current = 'said';
      return;
    }

    failed.current = null;
    loading.current = true;
    void ports.loadDiff().then((module) => {
      loading.current = false;

      if (!element.isConnected || !changes.get().open) {
        return;
      }

      if (module === null) {
        failed.current = 'failed';
        ports.draw();
        return;
      }

      const now = changes.repository.get().list;

      // The list went or emptied while the module loaded, as when another range was chosen: the next draw says why, or mounts once it is read.
      if (now === null || now.rows.length === 0) {
        ports.draw();
        return;
      }

      mounted.current = element;
      changes.mountViewer(element, module, shownIn(pane), header);
    });
  });

  useLayoutEffect(
    () => () => {
      if (mounted.current !== null) {
        changes.dropViewer(mounted.current);
      }
    },
    [],
  );

  const note = changes.mountedOn(host)
    ? null
    : repository.error !== null && list === null
      ? repository.error
      : list === null
        ? 'Reading the changes…'
        : list.rows.length === 0
          ? emptyNote(list)
          : failed.current === 'failed'
            ? 'The diff viewer could not be loaded. Reload the page to try again.'
            : 'Loading the diff viewer…';
  const bar = (shown: Shown, treeButton: VNode | null) => {
    const handlers: ChangesBarHandlers = {
      back: changes.back,
      goTo: changes.goTo,
      more: changes.more,
      open: (path) => changes.openChanges(path),
      viewed: (path) => void changes.toggleViewed(path),
      hideViewed: changes.hideViewed,
      collapseAll: changes.collapseAll,
      wrap: () => changes.wrap(shown),
      refresh: changes.refreshAll,
      layout: changes.layout,
      whitespace: changes.whitespace,
      commitDate: changes.commitDate,
      compareFilter: changes.compareFilter,
      comparePick: (point) => changes.comparePick(point, pinnedIn(pane)),
    };
    const file = view.file;

    return (
      <ChangesBarHandlersContext.Provider value={handlers}>
        <ChangesBar
          changes={changes.tabView()}
          wrapped={shown.wrap}
          tree={{
            treeButton,
            fileOpen: file !== null,
            file:
              file === null ? null : (
                <RepositoryFileHead
                  file={file}
                  list={list}
                  rootPath={repository.reads.stack?.root ?? ''}
                  quoteSelected={view.selection?.in === 'file'}
                  extra={file.rowPath == null ? null : <FileToggle onDiff={changes.fileDiff} />}
                  wrapped={shown.wrap}
                  pageKey={ports.key() ?? ''}
                  handlers={{ quote: changes.quote, source: changes.toggleSource, wrap: () => changes.wrap(shown) }}
                />
              ),
            compare: view.compare === null ? null : changes.comparePoints(view.compare.point),
            layout: storedLayout() ?? 'auto',
            useCommitterDate: usesCommitterDate(),
          }}
        />
      </ChangesBarHandlersContext.Provider>
    );
  };

  return (
    <RepositoryPane
      pane={pane}
      mode="changes"
      view={view}
      commands={changes}
      ports={ports}
      bar={bar}
      tree={(pinned, canPin) => (
        <ChangesTreeHandlersContext.Provider
          value={{
            range: (range) => changes.treeRange(range, pinned),
            fileDiff: (path, range) => changes.treeFile(path, range, pinned),
            fileChange: (path) => changes.treeFile(path, UNCOMMITTED, pinned),
            viewed: (path) => void changes.tickUncommitted(path),
            menu: changes.treeMenu,
            compare: (point) => changes.compare(point, pinned),
          }}
        >
          <ChangesTreeView state={{ ...repository.reads, ...view.tree }} list={list} shown={repository.range} now={Date.now()} pinned={pinned} canPin={canPin} mode="changes" loading={repository.loading} useCommitterDate={usesCommitterDate()} />
        </ChangesTreeHandlersContext.Provider>
      )}
      viewKey={changes.viewKey}
      rowToggled={changes.rowToggled}
      press={changes.press}
      drawn={(element, shown) => changes.drawn(element, shown, header)}
    >
      {note === null ? null : <p class="empty">{note}</p>}
    </RepositoryPane>
  );
}
