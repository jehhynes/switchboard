import { describe, expect, it } from 'vitest';
import { mount } from '../island.js';
import { drawShell } from '../shell.js';

const SPANS = [{ min: 200, max: 600 }, { min: 400, max: 1200 }] as const;

describe('the shell', () => {
  it("draws the page's frame in order, the toast and Settings last, and gives each host", () => {
    const root = document.createElement('div');
    const frame = drawShell(root, ...SPANS);
    const children = [...root.children].map((one) => `${one.tagName.toLowerCase()}${one.id === '' ? '' : `#${one.id}`}${one.className === '' ? '' : `.${one.className.replaceAll(' ', '.')}`}`);

    expect(children).toEqual([
      'div#page-background',
      'nav.icon-strip',
      'aside.side',
      'div.sash.side-sash',
      'div.drawer-backdrop',
      'main.main',
      'div.sash.chat-sash',
      'aside#detail.detail',
      'nav.bottom-bar',
      'div#hold-talk',
      'div#list-dialog',
      'div#dialog',
      'div#states-dialog',
      'div#lightbox',
      'div#connection',
      'div.live',
      'div#toast',
      'div#settings',
    ]);
    expect([...frame.side.children].map((one) => one.id || one.className)).toEqual(['side-head', 'conn-banner-host', 'list', 'install-invite', 'sash drawer-sash']);
    expect([...frame.main.children].map((one) => one.id || one.className)).toEqual(['head', 'conn-banner-host', 'panel', 'note', 'composer']);
    expect(frame.sideHead.parentElement).toBe(frame.side);
    expect(frame.list.id).toBe('list');
    expect(frame.drawerSash.getAttribute('aria-valuemin')).toBe('200');
    expect(frame.sideSash.getAttribute('aria-valuemax')).toBe('600');
    expect(frame.chatSash.getAttribute('aria-valuemin')).toBe('400');
    expect(frame.chatSash.getAttribute('aria-valuemax')).toBe('1200');
    expect(frame.composer.hidden).toBe(true);
    expect(frame.detailHead.parentElement?.id).toBe('detail');
    expect(frame.detailBody.className).toBe('detail-body scroll');
    expect(frame.banners).toEqual([frame.side.children[1], frame.main.children[1]]);
    // The hold-to-talk button's host is the page's own, outside every column, so it keeps to the screen's corner in every layout.
    expect([frame.iconStrip, frame.backdrop, frame.head, frame.panel, frame.note, frame.phoneBar, frame.holdTalk, frame.listDialog, frame.dialog, frame.statesDialog, frame.lightbox, frame.connection, frame.toast, frame.settings, frame.pageBackground]).toEqual([
      root.children[1],
      root.children[4],
      frame.main.children[0],
      frame.main.children[2],
      frame.main.children[3],
      root.children[8],
      root.children[9],
      root.children[10],
      root.children[11],
      root.children[12],
      root.children[13],
      root.children[14],
      root.children[16],
      root.children[17],
      root.children[0],
    ]);
  });

  it('starts empty in a root that held a page', () => {
    const root = document.createElement('div');
    const first = drawShell(root, ...SPANS);

    mount(first.list, <p>row</p>);
    root.append(document.createElement('span'));

    const second = drawShell(root, ...SPANS);

    expect(root.querySelector('span')).toBeNull();
    expect(root.querySelectorAll('#list')).toHaveLength(1);
    expect(second.list.textContent).toBe('');
    expect(second.list).not.toBe(first.list);
    expect(root.contains(first.list)).toBe(false);
  });
});
