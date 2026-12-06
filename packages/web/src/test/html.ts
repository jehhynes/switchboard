import { h, render } from 'preact';
import type { ComponentChild } from 'preact';
import { MarkdownLinksContext } from '../markdown/markdownLinks.js';
import type { MarkdownLinks } from '../markdown/markdownLinks.js';

/** Markdown link handlers that open nothing, for a tree drawn only to read its markup. */
const NO_LINKS: MarkdownLinks = { openFile: () => {}, openWorktreeFile: () => {}, openArtifact: () => {}, openWebLink: () => false };

/** The HTML a Preact tree draws, for tests that read a part's markup. */
export function html(tree: ComponentChild): string {
  const host = document.createElement('div');

  render(h(MarkdownLinksContext.Provider, { value: NO_LINKS }, tree), host);
  return host.innerHTML;
}
