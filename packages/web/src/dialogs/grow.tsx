// Text boxes that grow with their text.
import type { ComponentProps, RefObject } from 'preact';
import { useEffect, useLayoutEffect, useRef } from 'preact/hooks';

/**
 * Sizes `box` to its text: from its `rows` or CSS min-height up to its CSS max-height, past which it scrolls. A box not laid out, as in a
 * test's document, keeps its size.
 */
export function grow(box: HTMLTextAreaElement): void {
  box.style.height = 'auto';

  if (box.scrollHeight === 0) {
    box.style.height = '';
    return;
  }

  const style = getComputedStyle(box);
  const border = (parseFloat(style.borderTopWidth) || 0) + (parseFloat(style.borderBottomWidth) || 0);

  box.style.height = `${box.scrollHeight + border}px`;
}

/**
 * A textarea that grows with its text as it is drawn and as it is typed in; its other attributes and its `onInput` pass through. `max`, when
 * given, is its tallest in pixels, read at each sizing, as a height that follows the visible viewport must be; `boxRef`, when given, is set to
 * the textarea.
 */
export function GrowingText({ max, boxRef, ...props }: ComponentProps<'textarea'> & { max?: () => number; boxRef?: RefObject<HTMLTextAreaElement | null> }) {
  const own = useRef<HTMLTextAreaElement>(null);
  const box = boxRef ?? own;
  const size = (element: HTMLTextAreaElement) => {
    if (max !== undefined) {
      element.style.maxHeight = `${max()}px`;
    }

    grow(element);
  };
  const latest = useRef(size);

  latest.current = size;

  // Every draw can change the text, as a redraw that restores a draft does.
  useLayoutEffect(() => {
    if (box.current !== null) {
      size(box.current);
    }
  });
  // A max that follows the viewport changes as a phone's keyboard opens or closes, which draws nothing.
  useEffect(() => {
    if (max === undefined) {
      return undefined;
    }

    const view = typeof visualViewport === 'object' && visualViewport !== null ? visualViewport : window;
    const resize = () => box.current !== null && latest.current(box.current);

    view.addEventListener('resize', resize);
    return () => view.removeEventListener('resize', resize);
  }, [max === undefined]);

  return (
    <textarea
      {...props}
      ref={box}
      onInput={(event) => {
        size(event.currentTarget);
        props.onInput?.(event);
      }}
    ></textarea>
  );
}
