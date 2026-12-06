// The artifacts' reader (architecture.md § Web page, File viewer): reads an open artifact's text by the page key, draws it through the file
// viewer, keeps the latest versions' drawn Markdown, and keeps and restores where its reader left its document.
import type { ComponentChild } from 'preact';
import type { ArtifactView } from '@switchboard/protocol';
import { markdownBody, renderMarkdown } from '../markdown/markdown.js';
import type { LinkAnswer, Markup } from '../markdown/markdown.js';
import type { PageState } from '../shell/pageState.js';
import { withScroll } from '../shell/route.js';
import type { ScrollPlace } from '../shell/route.js';
import { artifactKind, artifactUrl } from './artifactFiles.js';
import { artifactFileSpec, renderArtifacts } from './artifacts.js';
import type { FileViews } from './fileView.js';
import { artifactTarget, decodedTarget, fileTabLink, localFileUrl } from './localLinks.js';

/** How many opened artifacts' drawn HTML the page keeps for its current scope (`ArtifactReader`). */
export const ARTIFACT_DOCS_KEPT = 8;

/** What the reader reads from the page and asks of it. */
export interface ArtifactReaderInputs {
  /** The page key, what the page shows, the work item's artifacts and their folder. */
  page(): Pick<PageState, 'key' | 'scope' | 'artifacts' | 'artifactsDir'>;
  /** Reads an artifact's text, within the page's read deadline. */
  fetch: typeof fetch;
  views: FileViews;
  shownPath(path: string): string;
  /** Draws a tree into a pane through the page's Preact panes. */
  drawPane(pane: HTMLElement, tree: ComponentChild): void;
  /** The scroll places this tab kept (route.ts). */
  scrollPlaces(): Record<string, ScrollPlace>;
  now(): number;
  /** The artifact whose tab is chosen, by path: its read draws the page again. */
  chosen(): string | null;
  /** Opens an artifact's tab, from the Artifacts tab's list. */
  open(path: string): void;
  draw(): void;
}

export interface ArtifactReader {
  /** Draws the chosen artifact into a pane, or the list of artifacts before the page has a key. */
  draw(pane: HTMLElement, chosen: ArtifactView | undefined): void;
  /** The scroll places with the place of the artifact a pane shows: its document's scroll top. */
  keep(places: Record<string, ScrollPlace>, workItemId: number, pane: HTMLElement): Record<string, ScrollPlace>;
  /** Whether an artifact shows as code: text, data and code, or Markdown showing its source. */
  code(artifact: ArtifactView): boolean;
  /** Drops the documents kept for another page key, work item or scope generation, which no draw shows again. */
  drop(): void;
}

type Doc = { updatedAt: number; html: Markup | null | undefined; text: string | null | undefined; top: number | null };

export function artifactReader(inputs: ArtifactReaderInputs): ArtifactReader {
  /** Each open artifact's Markdown markup by its path and version (null when it could not be read or is code, undefined while it loads), and where it scrolls to once drawn. */
  const docs = new Map<string, Doc>();
  /** An open artifact's key in `docs`: the page key, the selection's work item and `scopeGen`, and the path, so another work item's artifact of the same path and time is never shown. */
  const docKey = (path: string): string => {
    const { key, scope } = inputs.page();

    return `${key ?? ''} ${scope?.workItemId ?? ''} ${scope?.scopeGen ?? ''} ${path}`;
  };
  const drop = (): void => {
    const scope = docKey('');

    for (const key of docs.keys()) {
      if (!key.startsWith(scope)) {
        docs.delete(key);
      }
    }
  };
  /**
   * Keeps an artifact's entry, dropping those of another page key, work item or scope generation, and past `ARTIFACT_DOCS_KEPT` the oldest,
   * which a draw that shows it again reads anew.
   */
  const keepDoc = (kept: string, entry: Doc): void => {
    drop();
    docs.delete(kept);
    docs.set(kept, entry);

    while (docs.size > ARTIFACT_DOCS_KEPT) {
      docs.delete(docs.keys().next().value!);
    }
  };
  /** The kept scroll top of an artifact's document for the work item shown; null for none. */
  const keptTop = (path: string): number | null => {
    const w = inputs.page().scope?.workItemId;

    return w == null ? null : (inputs.scrollPlaces()[`${w} artifact:${path}`]?.top ?? null);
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
    const entry: Doc = { updatedAt: artifact.updatedAt, html: undefined, text: undefined, top };

    keepDoc(kept, entry);
    const response = await inputs.fetch(artifactUrl(key, path), { credentials: 'same-origin', cache: 'no-store' }).catch(() => null);
    const text = response?.ok === true ? await response.text() : null;
    const dir = inputs.page().artifactsDir ?? null;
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

      return inputs.page().artifacts.some((one) => one.path === to.name)
        ? { attributes: { href: artifactUrl(key, to.name), 'data-action': 'artifact', 'data-path': to.name } }
        : { attributes: { href: artifactUrl(key, to.name), target: '_blank', rel: 'noopener noreferrer' } };
    };

    if (docs.get(kept) !== entry) {
      return;
    }

    entry.text = text;
    entry.html = text === null ? null : artifactKind(artifact) === 'code' ? null : renderMarkdown(markdownBody(text), base, link);

    if (inputs.chosen() === path) {
      inputs.draw();
    }
  };

  return {
    draw: (pane, artifact) => {
      const { key, artifactsDir } = inputs.page();

      if (artifact === undefined || key === null) {
        inputs.drawPane(pane, renderArtifacts(inputs.page(), inputs.now(), inputs.open));
        return;
      }

      const kept = docs.get(docKey(artifact.path));

      // A new version replaces the one shown, and a Markdown artifact keeps the reader's place.
      if ((artifact.type === 'markdown' || artifactKind(artifact) === 'code') && kept?.updatedAt !== artifact.updatedAt) {
        const open = pane.querySelector<HTMLElement>(':scope > .artifact-view');

        // A document shown anew, as after a reload, comes back to its kept place.
        void fill(key, artifact, open?.dataset['artifact'] === artifact.path ? (open.querySelector<HTMLElement>('.artifact-doc')?.scrollTop ?? 0) : (keptTop(artifact.path) ?? 0));
      }

      const doc = docs.get(docKey(artifact.path));

      inputs.views.draw(pane, artifactFileSpec(key, artifact, doc?.updatedAt === artifact.updatedAt ? doc : undefined, artifactsDir ?? null, inputs.shownPath));

      if (doc?.updatedAt === artifact.updatedAt && doc.html !== undefined && doc.top !== null) {
        const shown = pane.querySelector<HTMLElement>('.artifact-doc');

        if (shown !== null) {
          shown.scrollTop = doc.top;
        }

        doc.top = null;
      }
    },
    keep: (places, w, pane) => {
      const view = pane.querySelector<HTMLElement>(':scope > .artifact-view');
      const doc = view?.dataset['artifact'] == null ? null : view.querySelector<HTMLElement>('.artifact-doc');

      return view?.dataset['artifact'] == null || doc == null ? places : withScroll(places, `${w} artifact:${view.dataset['artifact']}`, { id: null, offset: 0, pinned: false, top: doc.scrollTop });
    },
    code: (artifact) => inputs.views.code(`artifact:${artifact.path}`, artifactKind(artifact)),
    drop,
  };
}
