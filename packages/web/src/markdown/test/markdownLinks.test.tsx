import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ComponentChildren } from 'preact';
import { worktreeMarkdown } from '../../changes/changesMarkdown.js';
import { COPIED_MS } from '../../shell/clipboard.js';
import { mount, unmount } from '../../shell/island.js';
import { renderMarkdown } from '../markdown.js';
import { MarkdownBody, MarkdownLinksContext } from '../markdownLinks.js';
import type { MarkdownLinks } from '../markdownLinks.js';
import { trusted } from '../trusted.js';

/** Markdown output in a `MarkdownBody` on the document, with links that record what they open; `opens` says whether the page opens web links. */
function draw(children: ComponentChildren, { opens = true, webLinks = true, onClick }: { opens?: boolean; webLinks?: boolean; onClick?: (event: MouseEvent) => void } = {}) {
  const host = document.createElement('div');
  const links: MarkdownLinks = { openFile: vi.fn(), openWorktreeFile: vi.fn(), openArtifact: vi.fn(), openWebLink: vi.fn(() => opens), openPicture: vi.fn() };

  const render = (next: ComponentChildren): void =>
    mount(
      host,
      <MarkdownLinksContext.Provider value={links}>
        <MarkdownBody class="body" webLinks={webLinks} {...(onClick === undefined ? {} : { onClick })}>
          {next}
        </MarkdownBody>
      </MarkdownLinksContext.Provider>,
    );

  document.body.append(host);
  render(children);

  return { host, links, redraw: render };
}

/** Clicks an element as a pointer does, with `init`'s keys held; whether the click was prevented, after which the browser does nothing. */
function press(element: Element, init: MouseEventInit = {}): boolean {
  const event = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0, ...init });
  let prevented = false;
  // Read after the page's handlers, then prevented, so jsdom does not follow the link.
  const after = (seen: Event): void => {
    prevented = seen.defaultPrevented;
    seen.preventDefault();
  };

  document.addEventListener('click', after, { once: true });
  element.dispatchEvent(event);
  return prevented;
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  delete (HTMLElement.prototype as Partial<HTMLElement>).scrollIntoView;
});

describe('Markdown output (markdownLinks.tsx)', () => {
  it('scrolls to the place a #name link names in the same output, opening the sections around it, by a click or Enter', () => {
    const shown: string[] = [];
    const { host } = draw(trusted(renderMarkdown('[to notes](#notes)\n\n## Notes\n\nText.')));

    Object.assign(HTMLElement.prototype, { scrollIntoView(this: HTMLElement) { shown.push(this.getAttribute('data-anchor') ?? ''); } });
    expect(press(host.querySelector('a.anchor-link')!)).toBe(false);
    host.querySelector<HTMLElement>('a.anchor-link')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    expect(shown).toEqual(['notes', 'notes']);
  });

  it('opens a link to a path in a file tab by its target as written, by a click or Enter', () => {
    const { host, links } = draw(trusted(renderMarkdown('See [notes](docs/notes.md#L4).')));
    const link = host.querySelector<HTMLElement>('a.path-link')!;

    press(link);

    const enter = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true });

    link.dispatchEvent(enter);
    expect(enter.defaultPrevented).toBe(true);
    expect(vi.mocked(links.openFile).mock.calls).toEqual([['docs/notes.md#L4'], ['docs/notes.md#L4']]);
  });

  it("opens a worktree file a Markdown file's preview links to on disk, at its line, and no line it does not name", () => {
    const { host, links } = draw(trusted(worktreeMarkdown('docs/plan.md', '[b](b.md#L3) and [c](../c.md)', (path) => `/raw/${path}`)));

    host.querySelectorAll<HTMLElement>('a.path-link').forEach((link) => press(link));
    expect(vi.mocked(links.openWorktreeFile).mock.calls).toEqual([
      ['docs/b.md', 3],
      ['c.md', null],
    ]);
    expect(links.openFile).not.toHaveBeenCalled();
  });

  it("opens another artifact a link names in place, and leaves a press with a key held or another button to the browser's new tab", () => {
    const { host, links } = draw(
      <a href="/v1/conversation/artifact/pk/chat/b.md" data-action="artifact" data-path="chat/b.md">
        b
      </a>,
    );
    const link = host.querySelector('a')!;

    expect(press(link, { ctrlKey: true })).toBe(false);
    expect(press(link, { metaKey: true })).toBe(false);
    expect(press(link, { shiftKey: true })).toBe(false);
    expect(press(link, { button: 1 })).toBe(false);
    expect(links.openArtifact).not.toHaveBeenCalled();
    expect(press(link)).toBe(true);
    expect(vi.mocked(links.openArtifact).mock.calls).toEqual([['chat/b.md']]);
  });

  it("copies a code block's text without its last line end, shows the copied indicator, and reverts after the timeout", async () => {
    vi.useFakeTimers();
    const writeText = vi.fn(async () => {});

    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    const { host } = draw(trusted(renderMarkdown('```\nnpm test\n```')));
    const button = host.querySelector<HTMLButtonElement>('.copy')!;
    const icon = button.querySelector('.codicon')!;

    press(button);
    expect(writeText.mock.calls).toEqual([['npm test']]);
    await vi.advanceTimersByTimeAsync(0);

    expect(button.classList.contains('copied')).toBe(true);
    expect(button.getAttribute('title')).toBe('Copied');
    expect(button.getAttribute('aria-label')).toBe('Copied');
    expect(icon.classList.contains('codicon-check')).toBe(true);
    expect(icon.classList.contains('codicon-copy')).toBe(false);

    await vi.advanceTimersByTimeAsync(COPIED_MS - 1);
    expect(button.classList.contains('copied')).toBe(true);

    await vi.advanceTimersByTimeAsync(1);
    expect(button.classList.contains('copied')).toBe(false);
    expect(button.getAttribute('title')).toBe('Copy code');
    expect(button.getAttribute('aria-label')).toBe('Copy code to clipboard');
    expect(icon.classList.contains('codicon-copy')).toBe(true);
    expect(icon.classList.contains('codicon-check')).toBe(false);
  });

  it('resets the copied indicator timer when clicked again before it reverts', async () => {
    vi.useFakeTimers();
    const writeText = vi.fn(async () => {});

    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    const { host } = draw(trusted(renderMarkdown('```\necho hi\n```')));
    const button = host.querySelector<HTMLButtonElement>('.copy')!;

    press(button);
    await vi.advanceTimersByTimeAsync(0);
    expect(button.classList.contains('copied')).toBe(true);

    await vi.advanceTimersByTimeAsync(COPIED_MS - 500);
    press(button);
    await vi.advanceTimersByTimeAsync(0);

    // Past the first click's deadline, the second click's timer still holds the indicator.
    await vi.advanceTimersByTimeAsync(600);
    expect(button.classList.contains('copied')).toBe(true);
    expect(button.getAttribute('title')).toBe('Copied');

    await vi.advanceTimersByTimeAsync(COPIED_MS - 600);
    expect(button.classList.contains('copied')).toBe(false);
    expect(button.getAttribute('title')).toBe('Copy code');
    expect(button.getAttribute('aria-label')).toBe('Copy code to clipboard');
  });

  it('does not show the copied indicator when the clipboard is missing or rejects', async () => {
    vi.useFakeTimers();
    const { host } = draw(trusted(renderMarkdown('```\nnpm test\n```')));
    const button = host.querySelector<HTMLButtonElement>('.copy')!;
    const icon = button.querySelector('.codicon')!;

    vi.stubGlobal('navigator', { ...navigator, clipboard: undefined });
    press(button);
    await vi.advanceTimersByTimeAsync(0);
    expect(button.classList.contains('copied')).toBe(false);
    expect(icon.classList.contains('codicon-copy')).toBe(true);

    const writeText = vi.fn(async () => {
      throw new Error('denied');
    });

    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    press(button);
    await vi.advanceTimersByTimeAsync(0);
    expect(writeText).toHaveBeenCalledTimes(1);
    expect(button.classList.contains('copied')).toBe(false);
    expect(button.getAttribute('title')).toBe('Copy code');
    expect(icon.classList.contains('codicon-copy')).toBe(true);
  });

  it('ignores a copy that resolves after the button is detached and cancels active timers on unmount', async () => {
    vi.useFakeTimers();
    let resolveWrite!: () => void;
    const writeText = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveWrite = resolve;
        }),
    );

    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    const first = draw(trusted(renderMarkdown('```\na\n```')));
    const detachedButton = first.host.querySelector<HTMLButtonElement>('.copy')!;

    press(detachedButton);
    unmount(first.host);
    resolveWrite();
    await vi.advanceTimersByTimeAsync(0);
    expect(detachedButton.classList.contains('copied')).toBe(false);

    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: vi.fn(async () => {}) } });
    const second = draw(trusted(renderMarkdown('```\nb\n```')));
    const activeButton = second.host.querySelector<HTMLButtonElement>('.copy')!;

    press(activeButton);
    await vi.advanceTimersByTimeAsync(0);
    expect(activeButton.classList.contains('copied')).toBe(true);
    unmount(second.host);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not mark changed code as copied when a deferred write resolves after rerender', async () => {
    vi.useFakeTimers();
    let resolveWrite!: () => void;
    const writeText = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          resolveWrite = resolve;
        }),
    );

    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    const { host, redraw } = draw(
      <div class="code-block">
        <button class="copy" type="button" data-action="copy-code" title="Copy code" aria-label="Copy code to clipboard">
          <span class="codicon codicon-copy" aria-hidden="true"></span>
        </button>
        <pre>
          <code>first</code>
        </pre>
      </div>,
    );
    const button = host.querySelector<HTMLButtonElement>('.copy')!;

    press(button);
    redraw(
      <div class="code-block">
        <button class="copy" type="button" data-action="copy-code" title="Copy code" aria-label="Copy code to clipboard">
          <span class="codicon codicon-copy" aria-hidden="true"></span>
        </button>
        <pre>
          <code>second</code>
        </pre>
      </div>,
    );
    // Preact reused the button in place while the code text changed.
    expect(host.querySelector('.copy')).toBe(button);

    resolveWrite();
    await vi.advanceTimersByTimeAsync(0);
    expect(button.classList.contains('copied')).toBe(false);
    expect(button.getAttribute('title')).toBe('Copy code');
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cancels the confirmation timer when a code block is replaced without unmounting MarkdownBody', async () => {
    vi.useFakeTimers();
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: vi.fn(async () => {}) } });
    const { host, redraw } = draw(trusted(renderMarkdown('```\nnpm test\n```')));
    const button = host.querySelector<HTMLButtonElement>('.copy')!;

    press(button);
    await vi.advanceTimersByTimeAsync(0);
    expect(button.classList.contains('copied')).toBe(true);
    expect(vi.getTimerCount()).toBe(1);

    redraw(trusted(renderMarkdown('Plain paragraph.')));
    expect(host.querySelector('.copy')).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('opens a web link through the page when it can, else leaves it to the browser, and leaves a question card\'s to the browser', () => {
    const markdown = trusted(renderMarkdown('[site](https://example.com/a)'));
    const opened = draw(markdown);

    expect(press(opened.host.querySelector('a')!)).toBe(true);
    expect(vi.mocked(opened.links.openWebLink).mock.calls).toEqual([['https://example.com/a', 'site']]);

    const refused = draw(markdown, { opens: false });

    expect(press(refused.host.querySelector('a')!)).toBe(false);
    expect(refused.links.openWebLink).toHaveBeenCalledTimes(1);

    const card = draw(markdown, { webLinks: false });

    expect(press(card.host.querySelector('a')!)).toBe(false);
    expect(card.links.openWebLink).not.toHaveBeenCalled();
  });

  it('gives a press its links did not take to its own click, and one they took to nothing else', () => {
    const onClick = vi.fn();
    const { host, links } = draw(trusted(renderMarkdown('Text and [notes](notes.md).')), { onClick });

    press(host.querySelector('p')!);
    expect(onClick).toHaveBeenCalledTimes(1);
    press(host.querySelector('a.path-link')!);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(links.openFile).toHaveBeenCalledTimes(1);
  });

  it('throws when drawn without the page\'s links, so a part that draws Markdown cannot leave its links dead', () => {
    expect(() => mount(document.createElement('div'), <MarkdownBody class="body">x</MarkdownBody>)).toThrow('Markdown output drawn outside its provider');
  });
});
