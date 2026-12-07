// The Changes tab's view in its pane (PRD R118, architecture.md § Web page, Changes tab): its tree, its bar with the list's counts, toggles and
// menus, and the diffs under it (changesDiffs.tsx); it draws the `changes` slice (changesSlice.ts) and its controls run that slice's commands.
import type { VNode } from 'preact';
import { useReducer, useRef } from 'preact/hooks';
import { ChangesBar, ChangesBarHandlersContext } from './changes.js';
import type { ChangesBarHandlers } from './changes.js';
import { ChangesDiffs } from './changesDiffs.js';
import { ChangesTreeHandlersContext, ChangesTreeView } from './changesTree.js';
import { usesCommitterDate } from './commitDate.js';
import type { ChangesSlice } from './changesSlice.js';
import type { ViewedTicks } from './viewedTicks.js';
import { FileToggle, RepositoryFileHead } from '../files/repositoryFileView.js';
import { RepositoryPane, pinnedIn } from '../files/repositoryPane.js';
import type { PanePorts, Shown } from '../files/repositoryPane.js';
import { UNCOMMITTED } from '../files/repositoryModel.js';
import { storedLayout } from '../files/wrapPreference.js';
import { usePanePlace } from '../shell/panes.js';
import { useSlice } from '../shell/store.js';

export function ChangesPane({ changes, ticks, ports }: { changes: ChangesSlice; ticks: ViewedTicks; ports: PanePorts }): VNode {
  const { host: pane } = usePanePlace();
  const view = useSlice(changes);
  const repository = useSlice(changes.repository);
  /** The diffs' keys, which the diffs' component sets. */
  const keys = useRef<((event: KeyboardEvent) => boolean) | null>(null);
  // The layout, Wrap and commit date choices this device keeps, which no slice holds: a change draws the pane again.
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  const choose =
    <A extends unknown[]>(command: (...args: A) => void) =>
    (...args: A): void => {
      command(...args);
      redraw(undefined);
    };
  const list = repository.list;

  const bar = (shown: Shown, treeButton: VNode | null) => {
    const handlers: ChangesBarHandlers = {
      back: changes.back,
      open: (path) => changes.openChanges(path),
      viewed: (path) => void ticks.toggle(path),
      hideViewed: changes.hideViewed,
      collapseAll: changes.collapseAll,
      wrap: choose(() => changes.wrap(shown)),
      refresh: changes.refreshAll,
      layout: choose(changes.layout),
      whitespace: changes.whitespace,
      commitDate: choose(changes.commitDate),
      compareClose: changes.compareClose,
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
                  handlers={{ quote: changes.quote, source: changes.toggleSource, wrap: choose(() => changes.wrap(shown)) }}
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
            viewed: (path) => void ticks.tickUncommitted(path),
            compare: (point) => changes.compare(point, pinned),
          }}
        >
          <ChangesTreeView state={{ ...repository.reads, ...view.tree }} list={list} shown={repository.range} now={Date.now()} pinned={pinned} canPin={canPin} mode="changes" loading={repository.loading} useCommitterDate={usesCommitterDate()} />
        </ChangesTreeHandlersContext.Provider>
      )}
      viewKey={(event) => keys.current?.(event) ?? false}
      rowToggled={changes.rowToggled}
      host={(shown) => <ChangesDiffs changes={changes} ticks={ticks} shown={shown} ports={ports} keys={keys} />}
    />
  );
}
