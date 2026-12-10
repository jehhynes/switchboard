// The artifacts' reader: reads an open artifact's text by the page key, shows it in the file viewer,
// keeps the latest versions' drawn Markdown, and keeps where its reader left its document.
import { h } from 'preact';
import type { ComponentChild } from 'preact';
import { useLayoutEffect } from 'preact/hooks';
import type { ArtifactView } from '@volant/shared/routes/fileRoutes';
import type { ScopeView } from '@volant/shared/routes/selectionRoutes';
import { markdownBody, renderMarkdown } from '../markdown/markdown.js';
import type { LinkAnswer, Markup } from '../markdown/markdown.js';
import type { ArtifactsSlice } from '../documents/artifactsSlice.js';
import { usePanePlace, useScrollPlace } from '../shell/panes.js';
import { useSlice } from '../shell/store.js';
import type { Readable, Store } from '../shell/store.js';
import { artifactKind, artifactUrl } from './artifactFiles.js';
import { artifactFileSpec, renderArtifacts } from './artifacts.js';
import { FileViewer } from './fileView.js';
import type { FileViews } from './fileView.js';
import { artifactTarget, decodedTarget, fileTabLink, localFileUrl, shownPath } from './localLinks.js';

/** How many opened artifacts' drawn HTML the page keeps for its current scope (`ArtifactReader`). */
export const ARTIFACT_DOCS_KEPT = 8;

export interface ArtifactReader {
  /**
   * The Artifacts tab's pane for a work item: the chosen artifact in the file viewer, its document back at the place it was left in, else the
   * list of artifacts, as before the page has a key.
   */
  Pane(props: { chosen: ArtifactView | undefined; workItemId: number | null }): ComponentChild;
  /** Whether an artifact shows as code: text, data and code, or Markdown showing its source. */
  code(artifact: ArtifactView): boolean;
  /** Drops the documents kept for another page key, work item or scope generation, which no draw shows again. */
  drop(): void;
  /** The documents' changes. */
  subscribe: Readable<unknown>['subscribe'];
}

type Doc = { readonly updatedAt: number; readonly html: Markup | null | undefined; readonly text: string | null | undefined };

/**
 * The artifacts' reader, which adds the `artifactDocs` slice: the latest version of each open artifact's document, read with `fetch` by the page
 * key (`link`) for the work item the session shows (`session`) from the artifacts' slice, shown by the file viewer (`views`); a document comes
 * back to the place this tab kept for it (`useScrollPlace`). `open` opens an artifact's tab from the Artifacts tab's list.
 */
export function artifactReader(
  store: Store,
  fetch: typeof globalThis.fetch,
  now: () => number,
  views: FileViews,
  artifacts: Pick<ArtifactsSlice, 'list' | 'dir'>,
  link: { key(): string | null },
  session: { scope(): ScopeView | null },
  open: (path: string) => void,
): ArtifactReader {
  /** Each open artifact's Markdown markup by its path and version (null when it could not be read or is code, undefined while it loads). */
  const docs = store.own<'artifactDocs', ReadonlyMap<string, Doc>>('artifactDocs', new Map());
  /** An open artifact's key in `docs`: the page key, the selection's work item and `scopeGen`, and the path, so another work item's artifact of the same path and time is never shown. */
  const docKey = (path: string): string => {
    const scope = session.scope();

    return `${link.key() ?? ''} ${scope?.workItemId ?? ''} ${scope?.scopeGen ?? ''} ${path}`;
  };
  /** The entries kept for the page key, work item and scope generation shown. */
  const current = (): Array<[string, Doc]> => {
    const scope = docKey('');

    return [...docs.get()].filter(([key]) => key.startsWith(scope));
  };
  const drop = (): void => {
    const kept = current();

    if (kept.length !== docs.get().size) {
      docs.set(new Map(kept));
    }
  };
  /**
   * Keeps an artifact's entry, dropping those of another page key, work item or scope generation, and past `ARTIFACT_DOCS_KEPT` the oldest,
   * which a draw that shows it again reads anew.
   */
  const keepDoc = (kept: string, entry: Doc): void => {
    docs.set(new Map([...current().filter(([key]) => key !== kept), [kept, entry] as [string, Doc]].slice(-ARTIFACT_DOCS_KEPT)));
  };
  /**
   * Reads an open artifact's text and draws a Markdown one as claude-collab's viewer does: its text fetched by the page key, without its front
   * matter, whose kind and title the head shows; its pictures from its folder, or from elsewhere through the local file route (`artifactTarget`);
   * a relative link to another artifact opening that one in place, to another file in the folder in a new tab, and to a file elsewhere in a file
   * tab; Mermaid included. Only an artifact's latest version is kept; an answer for a version replaced since is dropped.
   */
  const fill = async (key: string, artifact: ArtifactView): Promise<void> => {
    const path = artifact.path;
    const kept = docKey(path);
    const entry: Doc = { updatedAt: artifact.updatedAt, html: undefined, text: undefined };

    keepDoc(kept, entry);
    const response = await fetch(artifactUrl(key, path), { credentials: 'same-origin', cache: 'no-store' }).catch(() => null);
    const text = response?.ok === true ? await response.text() : null;
    const dir = artifacts.dir();
    /** Where a relative target lies: in the artifact route, or a local file by its absolute path (`artifactTarget`). */
    const place = (target: string, isLink = false): { name: string } | { path: string } | null => artifactTarget(artifact, dir, decodedTarget(target), isLink);
    const base = (src: string): string | null => {
      const to = place(src.split(/[?#]/)[0]!);

      return to === null ? null : 'name' in to ? artifactUrl(key, to.name) : localFileUrl(key, to.path, true);
    };
    const link = (href: string): LinkAnswer => {
      const at = href.indexOf('#');
      const to = href.startsWith('#') ? null : place(href.slice(0, at === -1 ? undefined : at), true);

      if (to === null) {
        return null;
      }

      if ('path' in to) {
        // `linkTarget` decodes the target and reads a `#` as its fragment, so a decoded name's `%` and `#` go back encoded.
        return fileTabLink(to.path.replace(/[%#]/g, encodeURIComponent) + (at === -1 ? '' : decodedTarget(href.slice(at))));
      }

      return artifacts.list().some((one) => one.path === to.name)
        ? { attributes: { href: artifactUrl(key, to.name), 'data-action': 'artifact', 'data-path': to.name } }
        : { attributes: { href: artifactUrl(key, to.name), target: '_blank', rel: 'noopener noreferrer' } };
    };

    if (docs.get().get(kept) !== entry) {
      return;
    }

    const read: Doc = { ...entry, text, html: text === null ? null : artifactKind(artifact) === 'code' ? null : renderMarkdown(markdownBody(text), base, link) };

    docs.set(new Map([...docs.get()].map(([one, doc]) => [one, doc === entry ? read : doc])));
  };

  /** Whether an artifact's text is read for the file viewer: Markdown and code; the viewer loads anything else by its address. */
  const read = (artifact: ArtifactView): boolean => artifact.type === 'markdown' || artifactKind(artifact) === 'code';
  const code = (artifact: ArtifactView): boolean => views.code(`artifact:${artifact.path}`, artifactKind(artifact));

  const Pane = ({ chosen, workItemId }: { chosen: ArtifactView | undefined; workItemId: number | null }): ComponentChild => {
    const { box } = usePanePlace();
    const kept = useSlice(docs);

    useSlice(views.choices);
    const key = link.key();
    const doc = chosen === undefined ? undefined : kept.get(docKey(chosen.path));
    const current = chosen !== undefined && doc?.updatedAt === chosen.updatedAt;
    const asCode = chosen !== undefined && code(chosen);

    // A new version replaces the one shown; the document keeps the reader's place while it is read.
    useLayoutEffect(() => {
      if (chosen !== undefined && key !== null && read(chosen) && !current) void fill(key, chosen);
    });
    useScrollPlace(
      chosen === undefined || key === null || workItemId === null || asCode ? null : `${workItemId} artifact:${chosen.path}`,
      () => box.querySelector<HTMLElement>('.artifact-doc') ?? box.querySelector<HTMLElement>(':scope > .file-viewer > .file-body'),
      chosen !== undefined && !asCode && (!read(chosen) || (current && doc?.html !== undefined)),
    );

    if (chosen === undefined || key === null) {
      return renderArtifacts(artifacts.list(), now(), open);
    }

    return h(FileViewer, {
      key: `artifact:${chosen.path}`,
      views,
      spec: artifactFileSpec(key, chosen, current ? doc : undefined, artifacts.dir(), (path) => shownPath(path, session.scope()?.cwd)),
    });
  };

  return {
    Pane,
    code,
    drop,
    subscribe: docs.subscribe,
  };
}
