// Presses and keys on Markdown output (markdown.ts). The renderer makes HTML, so its links and copy buttons name what they do in `data-action`,
// and one delegated handler on the element that holds the output (`MarkdownBody`) runs them, with what the page that draws it opens.
import type { ComponentChildren } from 'preact';
import { useContext, useLayoutEffect, useRef } from 'preact/hooks';
import { COPIED_MS, copyText } from '../shell/clipboard.js';
import { handlersContext } from '../shell/handlersContext.js';
import { DiagramsContext } from './diagrams.js';
import { webLink } from './markdown.js';

/** What a link in Markdown output opens, as the page that draws it does. */
export interface MarkdownLinks {
  /** A link to a path (`local-file`), by its target as written: in a file tab. */
  openFile(target: string): void;
  /** A link to a worktree file in a Markdown file's preview (`changes-file`): the file on disk in the Files tab, at its line. */
  openWorktreeFile(path: string, line: number | null): void;
  /** A link to another artifact in a Markdown artifact (`artifact`): in place. */
  openArtifact(path: string): void;
  /** A web link; true when the page opened it itself, false to leave it to the browser. */
  openWebLink(url: string, name: string): boolean;
  /** A reply's thumbnail (`picture`): the reply's pictures over the page, from this one. */
  openPicture(thumbnail: HTMLImageElement): void;
}

/** The links of the page that draws Markdown output. */
export const MarkdownLinksContext = handlersContext<MarkdownLinks>('Markdown output');

interface CopiedState {
  timer: ReturnType<typeof setTimeout>;
  title: string | null;
  label: string | null;
  text: string;
}

/** The text a code block's copy button copies, without its trailing newline. */
function codeBlockText(button: HTMLElement): string {
  return (button.parentElement?.querySelector('pre')?.textContent ?? '').replace(/\n$/, '');
}

/** Cancels a copy button's active timer and restores its default attributes when still connected. */
function revertCopied(active: Map<HTMLElement, CopiedState>, button: HTMLElement): void {
  const state = active.get(button);

  if (state === undefined) {
    return;
  }

  clearTimeout(state.timer);
  active.delete(button);

  if (!button.isConnected) {
    return;
  }

  button.classList.remove('copied');

  if (state.title === null) {
    button.removeAttribute('title');
  } else {
    button.setAttribute('title', state.title);
  }

  if (state.label === null) {
    button.removeAttribute('aria-label');
  } else {
    button.setAttribute('aria-label', state.label);
  }

  const icon = button.querySelector('.codicon');

  icon?.classList.remove('codicon-check');
  icon?.classList.add('codicon-copy');
}

/** Shows the copied confirmation on a Markdown copy button and reverts it after `COPIED_MS`, resetting any active timer. */
function markCopied(active: Map<HTMLElement, CopiedState>, button: HTMLElement, text: string): void {
  const existing = active.get(button);
  const title = existing !== undefined ? existing.title : button.getAttribute('title');
  const label = existing !== undefined ? existing.label : button.getAttribute('aria-label');

  if (existing !== undefined) {
    clearTimeout(existing.timer);
  }

  button.classList.add('copied');
  button.setAttribute('title', 'Copied');
  button.setAttribute('aria-label', 'Copied');

  const icon = button.querySelector('.codicon');

  icon?.classList.remove('codicon-copy');
  icon?.classList.add('codicon-check');

  const timer = setTimeout(() => revertCopied(active, button), COPIED_MS);

  active.set(button, { timer, title, label, text });
}

/**
 * Runs a press on Markdown output drawn in `holder`; true when it was one of the output's links or copy buttons. Web links are the page's only
 * where `webLinks`.
 */
export function markdownClick(
  links: MarkdownLinks,
  event: MouseEvent,
  holder: HTMLElement,
  webLinks = true,
  onCopied?: (button: HTMLElement, text: string) => void,
): boolean {
  const target = event.target as HTMLElement;
  const found = target.closest<HTMLElement>('[data-action]');
  const control = found !== null && holder.contains(found) ? found : null;

  switch (control?.dataset['action']) {
    case 'anchor': {
      // A link to a place in the same Markdown (markdown.ts): the heading or footnote of that name in the same document.
      const place = [...holder.querySelectorAll<HTMLElement>('[data-anchor]')].find((one) => one.dataset['anchor'] === control.dataset['target']);

      // A place inside a closed section is shown first, each section around it opened.
      for (let section = place?.parentElement?.closest('details'); section; section = section.parentElement?.closest('details')) {
        section.open = true;
      }

      place?.scrollIntoView?.({ block: 'start' });
      return true;
    }
    case 'copy-code': {
      const text = codeBlockText(control);

      void copyText(text).then((ok) => {
        if (ok && control.isConnected && holder.contains(control) && codeBlockText(control) === text) {
          onCopied?.(control, text);
        }
      });
      return true;
    }
    case 'local-file':
      links.openFile(control.dataset['target'] ?? '');
      return true;
    case 'picture':
      if (control instanceof HTMLImageElement) {
        links.openPicture(control);
      }

      return true;
    case 'changes-file': {
      const line = Number(control.dataset['line']);

      links.openWorktreeFile(control.dataset['path'] ?? '', Number.isInteger(line) && line > 0 ? line : null);
      return true;
    }
    case 'artifact':
      // Another artifact opens in place, unless asked for in a new tab, which its address gives the browser.
      if (!(event.ctrlKey || event.metaKey || event.shiftKey || event.button !== 0)) {
        event.preventDefault();
        links.openArtifact(control.dataset['path'] ?? '');
      }

      return true;
  }

  const web = webLinks ? target.closest<HTMLAnchorElement>('a[href][target="_blank"]') : null;

  if (web !== null && holder.contains(web) && webLink(web.getAttribute('href') ?? '') && links.openWebLink(web.href, web.textContent ?? '')) {
    event.preventDefault();
    return true;
  }

  return false;
}

/**
 * Enter on a focused link to a place in the same Markdown or to a path follows it, as a click does, and Enter or Space on a reply's thumbnail
 * opens it, each going no further, as to a question card's Enter.
 */
export function markdownKey(event: KeyboardEvent): void {
  const target = event.target instanceof HTMLElement ? event.target : null;
  const link = event.key === 'Enter' && target?.matches('a.anchor-link[data-action="anchor"], a.path-link[data-action="local-file"]') === true;
  const thumbnail = (event.key === 'Enter' || event.key === ' ') && !event.ctrlKey && !event.metaKey && !event.altKey && target?.matches('img[data-action="picture"]') === true;

  if (link || thumbnail) {
    event.preventDefault();
    event.stopPropagation();
    target!.click();
  }
}

/**
 * The element that holds Markdown output, a `div` or a `span` with its classes, whose presses and keys run the output's links (`markdownClick`)
 * before `onClick`, and which draws the output's Mermaid diagrams after each of its draws (diagrams.ts). A question card's web links open in a
 * browser tab (`webLinks` false).
 */
export function MarkdownBody({ tag = 'div', class: name, webLinks = true, onClick, children }: { tag?: 'div' | 'span'; class: string; webLinks?: boolean; onClick?: (event: MouseEvent) => void; children: ComponentChildren }) {
  const links = MarkdownLinksContext.use();
  const diagrams = useContext(DiagramsContext);
  const holder = useRef<HTMLDivElement & HTMLSpanElement>(null);
  const copied = useRef(new Map<HTMLElement, CopiedState>());
  const Tag = tag;

  useLayoutEffect(() => {
    const element = holder.current;

    if (element !== null) {
      for (const [button, state] of [...copied.current.entries()]) {
        if (!button.isConnected || !element.contains(button) || codeBlockText(button) !== state.text) {
          revertCopied(copied.current, button);
        }
      }

      if (diagrams !== null) diagrams.draw(element);
    }
  });

  useLayoutEffect(() => {
    const active = copied.current;

    return () => {
      for (const button of [...active.keys()]) {
        revertCopied(active, button);
      }
    };
  }, []);

  return (
    <Tag
      ref={holder}
      class={name}
      onClick={(event) => {
        if (!markdownClick(links, event, event.currentTarget, webLinks, (button, text) => markCopied(copied.current, button, text))) {
          onClick?.(event);
        }
      }}
      onKeyDown={markdownKey}
    >
      {children}
    </Tag>
  );
}
