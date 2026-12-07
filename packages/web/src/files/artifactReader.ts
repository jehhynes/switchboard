// The artifacts' reader (architecture.md § Web page, File viewer): reads an open artifact's text by the page key, draws it through the file
// viewer, keeps the latest versions' drawn Markdown, and keeps and restores where its reader left its document.
import type { VNode } from 'preact';
import type { ArtifactView, ScopeView } from '@switchboard/protocol';
import { markdownBody, renderMarkdown } from '../markdown/markdown.js';
import type { LinkAnswer, Markup } from '../markdown/markdown.js';
import type { ArtifactsSlice } from '../documents/artifactsSlice.js';
import type { DeviceStorage } from '../shell/deviceStorage.js';
import { parseScrolls, SCROLL_KEY, withScroll } from '../shell/route.js';
import type { Readable, Store } from '../shell/store.js';
import type { ScrollPlace } from '../shell/route.js';
import { artifactKind, artifactUrl } from './artifactFiles.js';
import { artifactFileSpec, renderArtifacts } from './artifacts.js';
import type { FileViews } from './fileView.js';
import { artifactTarget, decodedTarget, fileTabLink, localFileUrl, shownPath } from './localLinks.js';

/** How many opened artifacts' drawn HTML the page keeps for its current scope (`ArtifactReader`). */
export const ARTIFACT_DOCS_KEPT = 8;

export interface ArtifactReader {
  /** Draws the chosen artifact into a pane, or gives the list of artifacts before the page has a key, for the page to draw. */
  draw(pane: HTMLElement, chosen: ArtifactView | undefined): VNode | undefined;
  /** The scroll places with the place of the artifact a pane shows: its document's scroll top. */
  keep(places: Record<string, ScrollPlace>, workItemId: number, pane: HTMLElement): Record<string, ScrollPlace>;
  /** Whether an artifact shows as code: text, data and code, or Markdown showing its source. */
  code(artifact: ArtifactView): boolean;
  /** Drops the documents kept for another page key, work item or scope generation, which no draw shows again. */
  drop(): void;
  /** The documents' changes, after which the page draws again. */
  subscribe: Readable<unknown>['subscribe'];
}

type Doc = { readonly updatedAt: number; readonly html: Markup | null | undefined; readonly text: string | null | undefined };

/**
 * The artifacts' reader, which adds the `artifactDocs` slice: the latest version of each open artifact's document, read with `fetch` by the page
 * key (`link`) for the work item the session shows (`session`) from the artifacts' slice, drawn by the file viewer (`views`); a document shown
 * anew comes back to the place this tab's `storage` kept for it. `open` opens an artifact's tab from the Artifacts tab's list.
 */
export function artifactReader(
  store: Store,
  fetch: typeof globalThis.fetch,
  storage: DeviceStorage,
  now: () => number,
  views: FileViews,
  artifacts: Pick<ArtifactsSlice, 'list' | 'dir'>,
  link: { key(): string | null },
  session: { scope(): ScopeView | null },
  open: (path: string) => void,
): ArtifactReader {
  /** Each open artifact's Markdown markup by its path and version (null when it could not be read or is code, undefined while it loads). */
  const docs = store.own<'artifactDocs', ReadonlyMap<string, Doc>>('artifactDocs', new Map());
  /** Where a document read anew scrolls to once drawn, by its entry, until drawn. */
  const tops = new WeakMap<Doc, number>();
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
  /** The kept scroll top of an artifact's document for the work item shown; null for none. */
  const keptTop = (path: string): number | null => {
    const w = session.scope()?.workItemId;

    return w == null ? null : (parseScrolls(storage.read(SCROLL_KEY))[`${w} artifact:${path}`]?.top ?? null);
  };
  /**
   * Reads an open artifact's text and draws a Markdown one as claude-collab's viewer does: its text fetched by the page key, without its front
   * matter, whose kind and title the head shows; its pictures from its folder, or from elsewhere through the local file route (`artifactTarget`);
   * a relative link to another artifact opening that one in place, to another file in the folder in a new tab, and to a file elsewhere in a file
   * tab; Mermaid included. Only an artifact's latest version is kept, with `top`, the scroll position to keep when it replaces the version shown,
   * which the next draw restores; an answer for a version replaced since is dropped.
   */
  const fill = async (key: string, artifact: ArtifactView, top: number): Promise<void> => {
    const path = artifact.path;
    const kept = docKey(path);
    const entry: Doc = { updatedAt: artifact.updatedAt, html: undefined, text: undefined };

    tops.set(entry, top);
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

    tops.set(read, top);
    docs.set(new Map([...docs.get()].map(([one, doc]) => [one, doc === entry ? read : doc])));
  };

  return {
    draw: (pane, artifact) => {
      const key = link.key();

      if (artifact === undefined || key === null) {
        return renderArtifacts(artifacts.list(), now(), open);
      }

      const kept = docs.get().get(docKey(artifact.path));

      // A new version replaces the one shown, and a Markdown artifact keeps the reader's place.
      if ((artifact.type === 'markdown' || artifactKind(artifact) === 'code') && kept?.updatedAt !== artifact.updatedAt) {
        const open = pane.querySelector<HTMLElement>(':scope > .artifact-view');

        // A document shown anew, as after a reload, comes back to its kept place.
        void fill(key, artifact, open?.dataset['artifact'] === artifact.path ? (open.querySelector<HTMLElement>('.artifact-doc')?.scrollTop ?? 0) : (keptTop(artifact.path) ?? 0));
      }

      const doc = docs.get().get(docKey(artifact.path));
      const top = doc === undefined ? undefined : tops.get(doc);

      views.draw(pane, artifactFileSpec(key, artifact, doc?.updatedAt === artifact.updatedAt ? doc : undefined, artifacts.dir(), (path) => shownPath(path, session.scope()?.cwd)));

      if (doc?.updatedAt === artifact.updatedAt && doc.html !== undefined && top !== undefined) {
        const shown = pane.querySelector<HTMLElement>('.artifact-doc');

        if (shown !== null) {
          shown.scrollTop = top;
        }

        tops.delete(doc);
      }

      return undefined;
    },
    keep: (places, w, pane) => {
      const view = pane.querySelector<HTMLElement>(':scope > .artifact-view');
      const doc = view?.dataset['artifact'] == null ? null : view.querySelector<HTMLElement>('.artifact-doc');

      return view?.dataset['artifact'] == null || doc == null ? places : withScroll(places, `${w} artifact:${view.dataset['artifact']}`, { id: null, offset: 0, pinned: false, top: doc.scrollTop });
    },
    code: (artifact) => views.code(`artifact:${artifact.path}`, artifactKind(artifact)),
    drop,
    subscribe: docs.subscribe,
  };
}
