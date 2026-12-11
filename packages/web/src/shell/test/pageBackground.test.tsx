import { describe, expect, it } from 'vitest';
import { type PageBackground, pageBackground } from '../pageBackground.js';

describe('the background image layer', () => {
  it('shows the image with Dim and Blur and marks the page while one is set, and clears both when it is removed or the page ends', () => {
    const host = document.createElement('div');
    const html = document.documentElement;
    const ended = new AbortController();
    const listeners = new Set<() => void>();
    let shown: PageBackground | null = null;
    const change = (next: PageBackground | null) => {
      shown = next;
      listeners.forEach((run) => run());
    };

    host.hidden = true;
    document.body.replaceChildren(host);
    pageBackground(host, () => shown, [(run) => (listeners.add(run), () => listeners.delete(run))], ended.signal);

    expect([html.classList.contains('page-background'), host.hidden, host.children.length]).toEqual([false, true, 0]);

    change({ src: '/v1/conversation/background?v=v1', dim: 60, blur: 24 });
    const image = host.querySelector('img')!;

    expect([html.classList.contains('page-background'), host.hidden, image.getAttribute('src'), image.alt]).toEqual([true, false, '/v1/conversation/background?v=v1', '']);
    expect([host.style.getPropertyValue('--vc-page-background-dim'), host.style.getPropertyValue('--vc-page-background-blur')]).toEqual(['60%', '24px']);

    // A new Dim keeps the same image element; a new version loads the new address.
    change({ src: '/v1/conversation/background?v=v1', dim: 30, blur: 0 });
    expect([host.querySelector('img'), host.style.getPropertyValue('--vc-page-background-dim'), host.style.getPropertyValue('--vc-page-background-blur')]).toEqual([image, '30%', '0px']);
    change({ src: '/v1/conversation/background?v=v2', dim: 30, blur: 0 });
    expect(host.querySelector('img')?.getAttribute('src')).toBe('/v1/conversation/background?v=v2');

    change(null);
    expect([html.classList.contains('page-background'), host.hidden, host.children.length]).toEqual([false, true, 0]);

    change({ src: '/v1/conversation/background?v=v2', dim: 60, blur: 24 });
    ended.abort();
    expect([html.classList.contains('page-background'), host.children.length, listeners.size]).toEqual([false, 0, 0]);
  });
});
