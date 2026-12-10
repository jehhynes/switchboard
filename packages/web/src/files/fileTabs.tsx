// The file tabs' kind: a tab per local file a link opened, in the order they were opened (localFiles.tsx).
import { FileIcon } from './fileIcons.js';
import { filePath, LocalTabButton, localTabName } from './localFiles.js';
import type { LocalFiles, LocalFilesView, LocalTab } from './localFiles.js';
import { MenuRow } from '../tabs/strip.js';
import { FIT_REST } from '../tabs/tabs.js';
import type { StripKind, TabKind, TabView } from '../tabs/tabs.js';
import { routeWith, whole } from '../shell/route.js';
import { usePanePlace, useScrollPlace } from '../shell/panes.js';
import { FileViewer } from './fileView.js';
import type { FileViews } from './fileView.js';
import type { VNode } from 'preact';

/** What a file tab does: shows its file, or closes. */
export interface FileTabActions {
  open(tab: LocalTab): void;
  close(tab: LocalTab): void;
}

/** The file tabs in the order they were opened, each with a close mark. */
export function fileStrip(files: () => Pick<LocalFilesView, 'tabs' | 'open'>, actions: FileTabActions): StripKind {
  return {
    tabs: (context) => {
      const view = files();

      return view.tabs.map((file): TabView => {
        const selected = context.shown === 'file' && file.id === view.open;
        const path = filePath(file);

        return {
          id: `file:${path}`,
          fit: FIT_REST,
          selected,
          unread: false,
          closable: true,
          subject: path,
          tab: () => LocalTabButton({ tab: file, selected, open: () => actions.open(file), close: () => actions.close(file) }),
          row: () => {
            const name = localTabName(file);
            const dir = file.entry.state === 'ok' && file.entry.data.kind === 'dir';

            return <MenuRow attrs={{ 'data-action': 'local-tab', 'data-local': String(file.id) }} icon={dir ? <span class="codicon codicon-folder" /> : <FileIcon path={name} />} label={name} type={dir ? 'folder' : 'file'} title={path} onClick={() => actions.open(file)} />;
          },
        };
      });
    },
  };
}

/** What the file tabs' kind does beyond its tabs: the file tabs and their viewer, opening a file's tab, and choosing it. */
export interface FileTabInput {
  files: Pick<LocalFiles, 'view' | 'shown' | 'codeShown' | 'spec' | 'select' | 'remove' | 'openTab' | 'closeTab'>;
  views: FileViews;
  /** Opens a file's tab at its line as no choice of the operator's (`openFileTab` in documents.ts). */
  openFile(path: string, line: number | null): void;
  choose(): void;
}

/** The file tabs' kind: the file shown and its line in the address (`p`, `l`). */
export function fileKind(input: FileTabInput): TabKind {
  const { files } = input;

  return {
    ...fileStrip(() => files.view, { open: (tab) => files.openTab(tab), close: (tab) => files.closeTab(tab) }),
    id: 'file',
    shows: () => files.shown() !== null,
    pane: {
      Pane: ({ workItemId }) => <FilePane input={input} workItemId={workItemId} />,
      classes: () => [files.codeShown() ? 'diff-pane' : 'framed'],
    },
    open: (route) => {
      if (route.t !== 'file') return false;

      const path = route.with?.['p'];

      if (path !== undefined) {
        input.openFile(path, whole(route.with?.['l']));
      }

      return true;
    },
    route: () => {
      const shown = files.shown();

      return shown === null ? { t: null } : { t: 'file', with: routeWith({ p: shown.target, l: shown.line }) };
    },
    show: (tab) => {
      const file = files.view.tabs.find((one) => filePath(one) === tab.subject);

      if (file !== undefined) {
        files.select(file.id);
      }

      input.choose();
    },
    close: (tab) => files.remove(tab.subject),
  };
}

/**
 * The file tab shown, in the file viewer; each file once read and not shown as code comes back to where it was left (`<work item> file:<target>`),
 * scrolled in its Markdown document or else in the pane's host. A file in the code view keeps its line instead.
 */
function FilePane({ input, workItemId }: { input: FileTabInput; workItemId: number | null }): VNode | null {
  const { host, box } = usePanePlace();
  const { files, views } = input;
  const tab = files.shown();
  const spec = files.spec();

  useScrollPlace(
    tab === null || workItemId === null || files.codeShown() ? null : `${workItemId} file:${tab.target}`,
    () => box.querySelector<HTMLElement>(':scope > .file-viewer > .file-body > .artifact-doc') ?? box.querySelector<HTMLElement>(':scope > .file-viewer > .file-body') ?? host,
    tab !== null && tab.entry.state !== 'loading',
  );

  return spec === null ? null : <FileViewer key={spec.id} views={views} spec={spec} />;
}
