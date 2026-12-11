import { act } from 'preact/test-utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PAGE_ASSETS } from '@volant/web';
import { Markup, renderReply } from '../../markdown/markdown.js';
import { modalLayers } from '../../shell/layers.js';
import { lightbox, replyPictures } from '../lightbox.js';
import type { Lightbox } from '../lightbox.js';

describe("a reply's lightbox", () => {
  let root: HTMLElement;
  let page: HTMLElement;
  let host: HTMLElement;
  let phone: boolean;
  let openFile: ReturnType<typeof vi.fn<(target: string) => void>>;
  let box: Lightbox;
  let ending: AbortController;
  let layers: ReturnType<typeof modalLayers>;

  /** Draws replies as the timeline does, their pictures under `/raw` but `denied.png`, each reply's thumbnails returned. */
  const draw = (...texts: string[]): HTMLImageElement[][] => {
    page.innerHTML = `<ol class="timeline">${texts.map((text, index) => `<li class="reply" data-id="r${index}"><div class="body">${Markup.html(renderReply(text, 'here', (src) => (src === 'denied.png' ? null : `/raw?path=${src}`)))}</div></li>`).join('')}</ol>`;

    return [...page.querySelectorAll('li.reply')].map((reply) => [...reply.querySelectorAll<HTMLImageElement>('img[data-action="picture"]')]);
  };
  const shown = () => host.querySelector<HTMLElement>('.lightbox');
  const count = () => shown()!.querySelector('.lightbox-count')!.textContent;
  const caption = () => shown()!.querySelector('.lightbox-caption')!.textContent;
  const button = (selector: string) => shown()!.querySelector<HTMLButtonElement>(selector)!;
  const key = (name: string, on: Element = document.activeElement ?? document.body) => act(() => void on.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })));
  const press = (on: Element) => act(() => (on as HTMLElement).click());
  const pointer = (type: string, x: number, y: number) =>
    act(() => void shown()!.querySelector('.lightbox-stage')!.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, pointerId: 1, isPrimary: true, bubbles: true })));
  /** A finger's drag on the stage from (100, 300) by `dx`, `dy`, in steps, then lifted; the click a lift makes goes to the stage. */
  const drag = async (dx: number, dy: number) => {
    await pointer('pointerdown', 100, 300);

    for (const part of [0.25, 0.5, 1]) {
      await pointer('pointermove', 100 + dx * part, 300 + dy * part);
    }

    await pointer('pointerup', 100 + dx, 300 + dy);
    await press(shown()?.querySelector('.lightbox-stage') ?? document.body);
  };

  beforeEach(() => {
    root = document.createElement('div');
    page = document.createElement('div');
    host = document.createElement('div');
    root.append(page, host);
    document.body.replaceChildren(root);
    phone = false;
    openFile = vi.fn<(target: string) => void>();
    ending = new AbortController();
    layers = modalLayers(root);
    box = lightbox({ host, layers, openFile, phone: () => phone, signal: ending.signal });
  });

  afterEach(() => {
    ending.abort();
    layers.close();
  });

  it("opens over the page at the thumbnail pressed, steps through only that reply's pictures that show, and leaves a broken one out", async () => {
    const [first, second] = draw('![Light](l.png) ![Dark](d.png) ![Denied](denied.png) ![Contrast](c.png) ![Fails](f.png)', '![Other](o.png)');

    // One the page could not load, as `watchPictures` marks it.
    first![3]!.parentElement!.classList.add('broken');
    expect(replyPictures(first![1]!).map((img) => img.alt)).toEqual(['Light', 'Dark', 'Contrast']);

    first![1]!.focus();
    await act(() => box.open(first![1]!));
    expect(shown()!.getAttribute('role')).toBe('dialog');
    expect(shown()!.getAttribute('aria-modal')).toBe('true');
    expect(count()).toBe('2 of 3');
    expect(caption()).toBe('Dark');
    expect(shown()!.querySelector<HTMLImageElement>('.lightbox-slide:not([aria-hidden]) img')!.getAttribute('src')).toBe('/raw?path=d.png');
    expect([...shown()!.querySelectorAll('.lightbox-dots > i')].map((dot) => dot.className)).toEqual(['', 'on', '']);
    // The page under it is inert, and the focus is on Close.
    expect(page.hasAttribute('inert')).toBe(true);
    expect(document.activeElement).toBe(button('.close'));
    expect(second).toHaveLength(1);
  });

  it('steps with the arrows and the Left and Right keys, stopping at each end, where the arrow is disabled', async () => {
    const [pictures] = draw('![A](a.png) ![B](b.png) ![C](c.png)');

    await act(() => box.open(pictures![0]!));
    expect(button('.prev').disabled).toBe(true);
    await key('ArrowLeft');
    expect(count()).toBe('1 of 3');
    await key('ArrowRight');
    expect([count(), caption()]).toEqual(['2 of 3', 'B']);
    await press(button('.next'));
    expect(count()).toBe('3 of 3');
    expect(button('.next').disabled).toBe(true);
    await key('ArrowRight');
    expect(count()).toBe('3 of 3');
    await press(button('.prev'));
    expect(count()).toBe('2 of 3');
    // The strip shows the picture stepped to.
    expect(shown()!.querySelector<HTMLElement>('.lightbox-track')!.style.transform).toBe('translateX(calc(-100% + 0px))');
  });

  it('closes on Escape, Close or a press on the backdrop, not on the picture, the caption or a button, and gives the focus back to the thumbnail', async () => {
    const [pictures] = draw('![A](a.png) ![B](b.png)');
    const open = async () => {
      pictures![1]!.focus();
      await act(() => box.open(pictures![1]!));
      expect(shown()).not.toBeNull();
    };

    await open();
    await key('Escape');
    expect(shown()).toBeNull();
    expect(page.hasAttribute('inert')).toBe(false);
    expect(document.activeElement).toBe(pictures![1]);

    await open();
    await press(button('.close'));
    expect(shown()).toBeNull();
    expect(document.activeElement).toBe(pictures![1]);

    await open();

    for (const kept of ['.lightbox-slide:not([aria-hidden]) img', '.lightbox-caption', '.prev']) {
      await press(shown()!.querySelector(kept)!);
      expect(shown(), kept).not.toBeNull();
    }

    await press(shown()!.querySelector('.lightbox-stage')!);
    expect(shown()).toBeNull();
    await open();
    await press(shown()!.querySelector('.lightbox-bar')!);
    expect(shown()).toBeNull();
  });

  it('hides the count, the arrows and the dots for a reply with one picture', async () => {
    const [pictures] = draw('Only ![One](one.png) here.');

    await act(() => box.open(pictures![0]!));
    expect(shown()!.classList.contains('single')).toBe(true);
    expect(count()).toBe('');
    expect(caption()).toBe('One');
    expect([button('.prev').disabled, button('.next').disabled]).toEqual([true, true]);
  });

  it("opens the picture shown in a file tab as the reply's link to it opens it, closing the lightbox", async () => {
    const [pictures] = draw('![A](./.wip/shots/a.png) ![B](file:///D:/shots/b%20c.png)');

    await act(() => box.open(pictures![1]!));
    await press(button('.open'));
    expect(shown()).toBeNull();
    expect(openFile.mock.calls).toEqual([['file:///D:/shots/b%20c.png']]);
    // The target is the one a link to the same picture names.
    page.innerHTML = Markup.html(renderReply('[b](file:///D:/shots/b%20c.png)'));
    expect(page.querySelector<HTMLElement>('a.path-link')!.dataset['target']).toBe('file:///D:/shots/b%20c.png');
  });

  it('leaves out a picture in a closed fold', async () => {
    const [pictures] = draw('![A](a.png)\n\n<details>\n<summary>More</summary>\n\n![Hidden](h.png)\n\n</details>');

    expect(pictures!.map((img) => img.alt)).toEqual(['A', 'Hidden']);
    expect(replyPictures(pictures![0]!).map((img) => img.alt)).toEqual(['A']);
    page.querySelector('details')!.open = true;
    expect(replyPictures(pictures![0]!).map((img) => img.alt)).toEqual(['A', 'Hidden']);
  });

  describe('on a phone', () => {
    beforeEach(() => {
      phone = true;
    });

    it('steps by a swipe past 50 px, and a shorter one, or one past an end, springs back', async () => {
      const [pictures] = draw('![A](a.png) ![B](b.png) ![C](c.png)');

      await act(() => box.open(pictures![0]!));
      await pointer('pointerdown', 100, 300);
      await pointer('pointermove', 70, 302);
      // The strip follows the finger, the next picture sliding in.
      expect(shown()!.classList.contains('dragging')).toBe(true);
      expect(shown()!.querySelector<HTMLElement>('.lightbox-track')!.style.transform).toBe('translateX(calc(0% + -30px))');
      await pointer('pointerup', 70, 302);
      expect(count()).toBe('1 of 3');
      expect(shown()!.classList.contains('dragging')).toBe(false);

      await drag(-80, 5);
      expect(shown()).not.toBeNull();
      expect(count()).toBe('2 of 3');
      await drag(80, -5);
      expect(count()).toBe('1 of 3');
      // Past the first picture the strip moves a third as far and steps nowhere.
      await drag(150, 0);
      expect(count()).toBe('1 of 3');
    });

    it('closes on a pull down past 90 px, the picture following the finger and the bars fading, and springs back from a shorter one', async () => {
      const [pictures] = draw('![A](a.png) ![B](b.png)');

      pictures![0]!.focus();
      await act(() => box.open(pictures![0]!));
      await pointer('pointerdown', 100, 300);
      await pointer('pointermove', 102, 360);
      const picture = shown()!.querySelector<HTMLImageElement>('.lightbox-slide:not([aria-hidden]) img')!;

      expect(picture.style.transform).toBe('translateY(60px) scale(0.97)');
      expect(shown()!.style.getPropertyValue('--vc-lightbox-pull')).toBe('0.2');
      await pointer('pointerup', 102, 360);
      expect(shown()).not.toBeNull();
      expect(picture.style.transform).toBe('');

      await drag(0, 120);
      expect(shown()).toBeNull();
      expect(document.activeElement).toBe(pictures![0]);
    });

    it('holds the pointer only once a press becomes a gesture, so a click on the picture stays on it', async () => {
      const [pictures] = draw('![A](a.png) ![B](b.png)');
      const held: number[] = [];

      await act(() => box.open(pictures![0]!));
      const stage = shown()!.querySelector<HTMLElement>('.lightbox-stage')!;

      stage.setPointerCapture = (id: number) => void held.push(id);
      await pointer('pointerdown', 100, 300);
      await pointer('pointermove', 103, 301);
      await pointer('pointerup', 103, 301);
      expect(held).toEqual([]);
      await press(shown()!.querySelector('.lightbox-slide:not([aria-hidden]) img')!);
      expect(shown()).not.toBeNull();
      await pointer('pointerdown', 100, 300);
      await pointer('pointermove', 60, 300);
      expect(held).toEqual([1]);
      await pointer('pointerup', 60, 300);
    });

    it('takes no gesture on a desktop', async () => {
      phone = false;
      const [pictures] = draw('![A](a.png) ![B](b.png)');

      await act(() => box.open(pictures![0]!));
      await pointer('pointerdown', 100, 300);
      await pointer('pointermove', 20, 300);
      await pointer('pointerup', 20, 300);
      expect(count()).toBe('1 of 2');
      expect(shown()!.classList.contains('dragging')).toBe(false);
    });
  });

  it('closes when the page ends', async () => {
    const [pictures] = draw('![A](a.png)');

    await act(() => box.open(pictures![0]!));
    ending.abort();
    expect(host.childElementCount).toBe(0);
  });
});

describe("a reply's thumbnails and lightbox, as styled", () => {
  const css = PAGE_ASSETS['page.css']!.body.toString();
  const block = (selector: string): string => {
    const at = css.indexOf(`${selector} {`);

    expect(at, selector).toBeGreaterThan(-1);
    return css.slice(at, css.indexOf('\n', at));
  };

  it('lays a row of thumbnails side by side, wrapping, 8 px apart', () => {
    expect(block('.reply .body p.pictures')).toContain('display: flex; flex-wrap: wrap; align-items: center; gap: calc(var(--vc-space) * 2);');
  });

  it('draws a thumbnail 160 px tall, 104 px in a conversation under 600 px wide, up to 2:1 on the code block fill, never cropped', () => {
    const thumbnail = block('.reply .body .picture:not(.broken)');

    expect(thumbnail).toContain('--thumb-h: 160px;');
    expect(thumbnail).toContain('height: var(--thumb-h); max-width: calc(var(--thumb-h) * 2);');
    expect(thumbnail).toContain('background: var(--vc-code-block);');
    expect(css).toMatch(/& > img \{ display: block; height: 100%; width: auto; max-width: calc\(var\(--thumb-h\) \* 2 - 2px\); object-fit: contain; \}\n {2}@container conversation \(max-width: 600px\) \{ --thumb-h: 104px; \}/);
  });

  it('marks a thumbnail button with a zoom-in cursor, a hover border and shadow, a focus outline and a press', () => {
    expect(block('.reply .body .picture.thumb:not(.broken)')).toContain('cursor: zoom-in;');
    expect(css).toMatch(/&:hover \{ border-color: var\(--vc-muted\); box-shadow: var\(--vc-shadow-popover\);/);
    expect(css).toMatch(/&:has\(> img:focus-visible\) \{ outline: 2px solid var\(--vc-focus\);/);
    expect(css).toContain('&:active { transform: scale(0.985); }');
  });

  it("puts the lightbox at the dialogs' layer, darker on a phone, where it has no arrows", () => {
    expect(block('.lightbox')).toContain('z-index: var(--vc-z-dialog);');
    expect(block('.lightbox')).toContain('--vc-lightbox-dim: 0.9;');
    expect(block(':where(html.phone) .lightbox')).toContain('--vc-lightbox-dim: 0.97;');
    expect(css).toMatch(/:where\(html\.phone\) \.lightbox \{[^]*?& \.lightbox-nav \{ display: none; \}/);
  });
});
