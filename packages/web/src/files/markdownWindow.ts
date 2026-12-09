// Open in new window for a Markdown document (fileView.tsx `FileHead`): the document as drawn, in a window of its own.
/**
 * Opens the Markdown document of the view whose Open in new window was pressed, as drawn, in a window of its own, with the page's styles and
 * without its buttons: a file tab's, an artifact's or the Changes tab's.
 */
export function openMarkdownWindow(button: HTMLElement): void {
  const shown = button.closest<HTMLElement>('.artifact-view, .diff-view');
  const doc = shown?.querySelector<HTMLElement>('.artifact-doc');

  if (shown === null || shown === undefined || doc === null || doc === undefined) {
    return;
  }

  const copy = doc.cloneNode(true) as HTMLElement;

  copy.querySelectorAll('.copy').forEach((button) => button.remove());
  // A blob: document has no base for the page's own paths, so its pictures and links name the server in full.
  copy.querySelectorAll<HTMLElement>('[src^="/"], [href^="/"]').forEach((node) => {
    for (const name of ['src', 'href']) {
      const value = node.getAttribute(name);

      if (value?.startsWith('/') === true && !value.startsWith('//')) {
        node.setAttribute(name, `${location.origin}${value}`);
      }
    }

    node.removeAttribute('data-action');
  });
  // The window has no route in its address, so a link to a place in the document is a plain fragment link to an id there.
  copy.querySelectorAll<HTMLElement>('[data-anchor]').forEach((node) => (node.id = node.dataset['anchor']!));
  copy.querySelectorAll<HTMLElement>('a.anchor-link').forEach((node) => {
    node.setAttribute('href', `#${node.dataset['target'] ?? ''}`);
    node.removeAttribute('data-action');
  });

  // The window's document is built from nodes, so the title and the copied Markdown go in as they are, escaped by the serializer.
  const page = document.implementation.createHTMLDocument(button.dataset['title'] ?? shown.querySelector('.artifact-title')?.textContent ?? '');
  const meta = (attributes: Record<string, string>): void => {
    const node = page.createElement('meta');

    Object.entries(attributes).forEach(([name, value]) => node.setAttribute(name, value));
    page.head.append(node);
  };

  page.documentElement.lang = 'en';
  meta({ charset: 'utf-8' });
  // At the device's width, so a phone draws it at the page's text size rather than zoomed out.
  meta({ name: 'viewport', content: 'width=device-width, initial-scale=1' });
  meta({ name: 'referrer', content: 'no-referrer' });

  for (const sheet of document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')) {
    if (!/^\/page\/(?:theme|codicon|page)-[0-9a-f]{16}\.css$/.test(new URL(sheet.href).pathname)) continue;

    const link = page.createElement('link');

    link.rel = 'stylesheet';
    link.href = sheet.href;
    page.head.append(link);
  }

  const view = page.createElement('div');
  const head = page.createElement('div');
  const title = page.createElement('span');

  page.body.className = 'artifact-window';
  view.className = 'artifact-view';
  head.className = 'artifact-head';
  title.className = 'artifact-title';
  title.textContent = page.title;
  // The window is not redrawn, so it shows when the artifact changed as the full time rather than an age that would go stale.
  const time = shown.querySelector('.artifact-age')?.cloneNode(true) as HTMLElement | undefined;

  if (time !== undefined) {
    time.textContent = time.title;
  }

  head.append(...[shown.querySelector('.artifact-head > .artifact-type')?.cloneNode(true)].filter((node): node is Node => node !== undefined), title, ...(time === undefined ? [] : [time]));
  view.append(head, page.importNode(copy, true));
  page.body.append(view);

  const html = `<!doctype html>${page.documentElement.outerHTML}`;
  const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));

  window.open(url, '_blank', 'noopener');
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}
