// The artifacts' kind of tab (architecture.md § Web page, Tabs): a tab per artifact not closed, newest first, and More's rows for the closed ones.
import type { VNode } from 'preact';
import type { ArtifactView } from '@switchboard/protocol';
import { artifactType } from '../files/artifactIcon.js';
import { FileIcon } from '../files/fileIcons.js';
import { FileTab } from '../files/localFiles.js';
import { timeAgo as ago } from '@switchboard/core/time';
import { MenuRow } from './strip.js';
import { FIT_REST } from './tabs.js';
import type { PaneContext, StripKind, TabKind, TabView } from './tabs.js';
import type { ScrollPlace } from '../shell/route.js';

/**
 * An artifact's tab: its file type icon, its title, and a close mark beside it in one cell, so each takes the keyboard on its own; with the unread
 * dot on its icon's corner while this device has not shown its version (`unreadArtifacts`). Its tooltip names its title, its type and when it changed.
 */
function ArtifactTab({ artifact, selected, unread, now, input }: { artifact: ArtifactView; selected: boolean; unread: boolean; now: number; input: ArtifactsStripInput }) {
  // Called rather than drawn as a component, so the strip's `data-id` lands on the tab's own element.
  return FileTab({
    attrs: { 'data-action': 'artifact', 'data-path': artifact.path },
    open: {},
    close: { 'data-action': 'close-artifact', 'data-path': artifact.path },
    onOpen: () => input.show(artifact.path),
    onClose: () => input.closeTab(artifact.path),
    path: artifact.path,
    label: artifact.title,
    title: `${artifact.title} · ${artifactType(artifact).name} · ${ago(artifact.updatedAt, now)}`,
    selected,
    unread,
    className: 'artifact-tab',
  });
}

/** The row of More for an artifact, whose tab is hidden or closed. */
function artifactRow(artifact: ArtifactView, unread: boolean, now: number, input: ArtifactsStripInput): VNode {
  return <MenuRow attrs={{ 'data-action': 'artifact', 'data-path': artifact.path }} onClick={() => input.show(artifact.path)} icon={<FileIcon path={artifact.path} />} label={artifact.title} type={artifactType(artifact).name} note={ago(artifact.updatedAt, now)} unread={unread} title={artifact.file ?? artifact.path} />;
}

/**
 * What the artifact tabs read: the work item's artifacts, the one the Artifacts pane shows, those whose tabs are closed (`closedArtifacts`),
 * those this device has not shown at their version (`unreadArtifacts`), and the time for their ages.
 */
export interface ArtifactsStripInput {
  artifacts(): readonly ArtifactView[];
  open(): string | null;
  closed(): ReadonlySet<string>;
  unread(): ReadonlySet<string>;
  now(): number;
  /** An artifact's tab or More row chosen: opens its tab. */
  show(path: string): void;
  /** An artifact's close mark: closes its tab as the strip does (`closeDoc`). */
  closeTab(path: string): void;
}

/**
 * The artifacts newest first, each with a close mark, but those closed unless shown; the unread dot while this device has not shown its version.
 * More lists the closed ones, newest first, and choosing one opens its tab again.
 */
export function artifactsStrip(input: ArtifactsStripInput): StripKind {
  /** The artifacts newest first, each with whether its tab shows in the strip (not closed, or the one shown) and whether it is unread. */
  const artifacts = (context: PaneContext): Array<{ artifact: ArtifactView; tabbed: boolean; unread: boolean }> => {
    const closed = input.closed();
    const unread = input.unread();
    const open = input.open();

    return [...input.artifacts()]
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((artifact) => ({ artifact, tabbed: !closed.has(artifact.path) || (context.shown === 'artifacts' && artifact.path === open), unread: unread.has(artifact.path) }));
  };

  return {
    tabs: (context) => {
      const now = input.now();
      const open = input.open();

      return artifacts(context)
        .filter((one) => one.tabbed)
        .map(({ artifact, unread }): TabView => {
          const selected = context.shown === 'artifacts' && artifact.path === open;

          return { id: `artifact:${artifact.path}`, fit: FIT_REST, selected, unread, closable: true, subject: artifact.path, tab: () => ArtifactTab({ artifact, selected, unread, now, input }), row: () => artifactRow(artifact, unread, now, input) };
        });
    },
    more: (context) => {
      const now = input.now();

      return artifacts(context)
        .filter((one) => !one.tabbed)
        .map(({ artifact, unread }) => ({ unread, row: () => artifactRow(artifact, unread, now, input) }));
    },
  };
}

/** What the artifacts' kind does beyond its tabs: draws the artifact chosen and keeps its place, opens, shows and closes an artifact's tab. */
export interface ArtifactsTabInput extends ArtifactsStripInput {
  /** The artifact whose tab is chosen, while the work item has it. */
  chosen(): ArtifactView | undefined;
  /** Whether an artifact shows as code, in the diff viewer's pane, rather than framed. */
  code(artifact: ArtifactView): boolean;
  draw(host: HTMLElement): VNode | undefined;
  keep(places: Record<string, ScrollPlace>, workItemId: number, host: HTMLElement): Record<string, ScrollPlace>;
  /** Opens an artifact's tab as no choice of the operator's (`openArtifactTab` in documents.ts). */
  openTab(path: string): void;
  /** An address names an artifact gone or closed on every device: History or Changes shows in its place. */
  gone(): void;
  /** Chooses the tab of an artifact. */
  choose(path: string): void;
  /** Shows the tab of an artifact kept for the work item again, as no choice of the operator's. */
  reopen(path: string): void;
  /** Closes an artifact's tab for the work item, on every device. */
  close(path: string): void;
}

/** The artifacts' kind: the artifact shown in the address's `t`, and kept for the work item while chosen. */
export function artifactsKind(input: ArtifactsTabInput): TabKind {
  /** Whether an artifact's tab can show: the work item has it and its tab is not closed. */
  const applies = (path: string): boolean => input.artifacts().some((one) => one.path === path) && !input.closed().has(path);

  return {
    ...artifactsStrip(input),
    id: 'artifacts',
    shows: () => input.open() !== null,
    pane: {
      // An open artifact stays as it is, so a frame or a video is not reloaded.
      draw: input.draw,
      classes: () => {
        const artifact = input.chosen();

        return artifact === undefined ? [] : [input.code(artifact) ? 'diff-pane' : 'framed'];
      },
      keep: input.keep,
    },
    open: (route) => {
      if (route.t?.startsWith('artifact:') !== true) return false;

      const path = route.t.slice('artifact:'.length);

      if (applies(path)) {
        input.openTab(path);
      } else {
        input.gone();
      }

      return true;
    },
    route: () => ({ t: `artifact:${input.open() ?? ''}` }),
    show: (tab) => input.choose(tab.subject),
    close: (tab) => input.close(tab.subject),
    // Kept for the work item, and shown again while the work item has it and it is not closed.
    saved: {
      reopen: (t) => {
        const path = t.startsWith('artifact:') ? t.slice('artifact:'.length) : null;

        if (path === null || !applies(path)) return false;
        input.reopen(path);
        return true;
      },
    },
  };
}
