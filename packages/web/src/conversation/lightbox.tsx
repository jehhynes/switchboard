// A reply's pictures over the page: its thumbnails (`replyPictures` in markdown.ts) open the lightbox at the one pressed, which steps through
// the reply's pictures that show. On a phone a swipe steps and a pull down closes it.
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import { mount, unmount } from '../shell/island.js';
import type { Layers } from '../shell/layers.js';

/** A picture the lightbox shows: its address, its alt text, and its target as a link to its file names it. */
export interface LightboxPicture {
  src: string;
  alt: string;
  target: string;
}

/** How far a finger moves before a press is a swipe or a pull, how far a swipe goes to step, and a pull to close, in CSS pixels. */
const GESTURE_START = 10;
const SWIPE_STEP = 50;
const PULL_CLOSE = 90;
/** How far a pull goes to fade the bars and the backdrop most. */
const PULL_FULL = 300;

/**
 * The shown pictures of the reply `thumbnail` is in: each thumbnail that loaded or still loads, outside a closed fold, in the reply's order;
 * a picture the page cannot show keeps its note and is left out.
 */
export function replyPictures(thumbnail: HTMLImageElement): HTMLImageElement[] {
  const reply = thumbnail.closest('.reply') ?? thumbnail.parentElement;

  return [...(reply?.querySelectorAll<HTMLImageElement>('img[data-action="picture"]') ?? [])].filter((img) => !img.parentElement!.classList.contains('broken') && img.closest('details:not([open])') === null);
}

interface Gesture {
  kind: 'swipe' | 'pull' | null;
  dx: number;
  dy: number;
}

const RESTING: Gesture = { kind: null, dx: 0, dy: 0 };

interface ViewProps {
  pictures: readonly LightboxPicture[];
  at: number;
  phone(): boolean;
  step(to: number): void;
  close(): void;
  openInTab(): void;
}

/**
 * The lightbox: the count, Open in tab and Close in its top bar, the pictures in a strip that shows one, the arrows beside it, the caption and,
 * on a phone, a dot per picture. Escape, Close and a press outside the picture, the caption and the buttons close it; the arrows and the Left
 * and Right keys step.
 */
function LightboxView({ pictures, at, phone, step, close, openInTab }: ViewProps) {
  const closeButton = useRef<HTMLButtonElement>(null);
  const [gesture, setGesture] = useState<Gesture>(RESTING);
  // The gesture as the last pointer event left it, which the next reads before the draw that shows it.
  const latest = useRef<Gesture>(RESTING);
  // The press under way, and whether the last one moved, so the click that ends a swipe or a pull closes nothing.
  const press = useRef<{ id: number; x: number; y: number } | null>(null);
  const moved = useRef(false);
  const picture = pictures[at]!;
  const single = pictures.length === 1;

  useLayoutEffect(() => {
    closeButton.current?.focus({ preventScroll: true });
  }, []);

  const keys = (event: KeyboardEvent): void => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close();
    } else if ((event.key === 'ArrowLeft' || event.key === 'ArrowRight') && !event.altKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      event.stopPropagation();
      step(at + (event.key === 'ArrowLeft' ? -1 : 1));
    }
  };
  const click = (event: MouseEvent): void => {
    const target = event.target as Element;

    if (moved.current) {
      moved.current = false;
      return;
    }

    if (target.closest('.lightbox-slide img, .lightbox-button, .lightbox-caption') === null) {
      close();
    }
  };
  const down = (event: PointerEvent): void => {
    moved.current = false;

    if (!phone() || !event.isPrimary || press.current !== null) {
      return;
    }

    press.current = { id: event.pointerId, x: event.clientX, y: event.clientY };
  };
  const move = (event: PointerEvent): void => {
    const start = press.current;

    if (start === null || event.pointerId !== start.id) {
      return;
    }

    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    let kind = latest.current.kind;

    if (kind === null) {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < GESTURE_START) {
        return;
      }

      // Across steps, down closes; a press that starts upward does neither.
      kind = Math.abs(dx) > Math.abs(dy) ? 'swipe' : dy > 0 ? 'pull' : null;

      if (kind === null) {
        press.current = null;
        return;
      }

      // Only a gesture holds the pointer: a held one retargets the click that ends a press, so a click on the picture would close the lightbox.
      (event.currentTarget as Element).setPointerCapture?.(event.pointerId);
    }

    moved.current = true;
    // A swipe past the first or the last picture moves a third as far, so the end shows.
    const end = (dx > 0 && at === 0) || (dx < 0 && at === pictures.length - 1);

    latest.current = kind === 'swipe' ? { kind, dx: end ? dx / 3 : dx, dy: 0 } : { kind, dx: 0, dy: Math.max(0, dy) };
    setGesture(latest.current);
  };
  const up = (event: PointerEvent): void => {
    const start = press.current;

    if (start === null || event.pointerId !== start.id) {
      return;
    }

    const done = latest.current;

    press.current = null;
    latest.current = RESTING;
    setGesture(RESTING);

    if (event.type === 'pointercancel') {
      return;
    }

    if (done.kind === 'swipe' && Math.abs(done.dx) >= SWIPE_STEP) {
      step(at + (done.dx < 0 ? 1 : -1));
    } else if (done.kind === 'pull' && done.dy >= PULL_CLOSE) {
      close();
    }
  };
  const pull = gesture.kind === 'pull' ? Math.min(1, gesture.dy / PULL_FULL) : 0;

  return (
    <div
      class={`lightbox${single ? ' single' : ''}${gesture.kind === null ? '' : ' dragging'}`}
      role="dialog"
      aria-modal="true"
      aria-label="Pictures"
      tabIndex={-1}
      style={pull === 0 ? undefined : { '--vc-lightbox-pull': String(pull) }}
      onKeyDown={keys}
      onClick={click}
    >
      <div class="lightbox-bar">
        <span class="lightbox-count" aria-live="polite">
          {single ? '' : `${at + 1} of ${pictures.length}`}
        </span>
        <button type="button" class="lightbox-button open" title="Open the picture in a tab" aria-label="Open in tab" onClick={openInTab}>
          <span class="codicon codicon-link-external" aria-hidden="true"></span>
          <span class="label">Open in tab</span>
        </button>
        <button ref={closeButton} type="button" class="lightbox-button square close" title="Close (Esc)" aria-label="Close" onClick={close}>
          <span class="codicon codicon-close" aria-hidden="true"></span>
        </button>
      </div>
      <div class="lightbox-stage" onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
        <div class="lightbox-track" style={{ transform: `translateX(calc(${-at * 100}% + ${gesture.dx}px))` }}>
          {pictures.map((one, index) => (
            <div class="lightbox-slide" key={index} aria-hidden={index === at ? undefined : 'true'}>
              <img
                src={one.src}
                alt={index === at ? one.alt : ''}
                draggable={false}
                style={index === at && gesture.dy > 0 ? { transform: `translateY(${gesture.dy}px) scale(${1 - pull * 0.15})` } : undefined}
              />
            </div>
          ))}
        </div>
        <button type="button" class="lightbox-button lightbox-nav prev" aria-label="Previous picture" title="Previous (Left arrow)" disabled={at === 0} onClick={() => step(at - 1)}>
          <span class="codicon codicon-chevron-left" aria-hidden="true"></span>
        </button>
        <button type="button" class="lightbox-button lightbox-nav next" aria-label="Next picture" title="Next (Right arrow)" disabled={at === pictures.length - 1} onClick={() => step(at + 1)}>
          <span class="codicon codicon-chevron-right" aria-hidden="true"></span>
        </button>
      </div>
      <div class="lightbox-caption">{picture.alt}</div>
      <div class="lightbox-dots" aria-hidden="true">
        {pictures.map((_one, index) => (
          <i key={index} class={index === at ? 'on' : undefined}></i>
        ))}
      </div>
    </div>
  );
}

export interface LightboxDeps {
  /** The lightbox's own host, a child of the page's root, so the page's layers make the rest of the page inert under it. */
  host: HTMLElement;
  /** The page's layers, told each time the lightbox opens or closes. */
  layers: Pick<Layers, 'sync'>;
  /** Opens a picture's file as a reply's link to it opens it: in a file tab. */
  openFile(target: string): void;
  /** Whether the page draws the phone's layout, where a swipe steps and a pull down closes. */
  phone(): boolean;
  signal: AbortSignal;
}

export interface Lightbox {
  /** Shows the pictures of the reply `thumbnail` is in, from it. */
  open(thumbnail: HTMLImageElement): void;
  /** Closes the lightbox, giving the focus back to the thumbnail that opened it. */
  close(): void;
}

/** The page's lightbox, drawn into its host while open, until `signal` ends. */
export function lightbox({ host, layers, openFile, phone, signal }: LightboxDeps): Lightbox {
  let shown: { pictures: LightboxPicture[]; at: number; opener: HTMLImageElement } | null = null;

  const draw = (): void => {
    if (shown === null) {
      unmount(host);
    } else {
      const { pictures, at } = shown;

      mount(host, <LightboxView pictures={pictures} at={at} phone={phone} step={step} close={close} openInTab={openInTab} />);
    }

    layers.sync();
  };
  const step = (to: number): void => {
    if (shown !== null && to >= 0 && to < shown.pictures.length && to !== shown.at) {
      shown = { ...shown, at: to };
      draw();
    }
  };
  const close = (): void => {
    if (shown === null) {
      return;
    }

    const { opener } = shown;

    shown = null;
    draw();

    if (opener.isConnected && document.activeElement !== opener) {
      opener.focus({ preventScroll: true });
    }
  };
  const openInTab = (): void => {
    const target = shown?.pictures[shown.at]?.target;

    close();

    if (target !== undefined) {
      openFile(target);
    }
  };

  signal.addEventListener('abort', () => {
    shown = null;
    unmount(host);
  });

  return {
    open: (thumbnail) => {
      const thumbnails = replyPictures(thumbnail);
      const at = thumbnails.indexOf(thumbnail);

      if (at === -1 || signal.aborted) {
        return;
      }

      const pictures = thumbnails.map((img) => ({ src: img.getAttribute('src') ?? '', alt: img.alt, target: img.dataset['target'] ?? '' }));

      shown = { pictures, at, opener: thumbnail };
      draw();
    },
    close,
  };
}
