// The page's root component: it draws the frame and its hosts. The page's tree fills the regions' hosts
// through portals (pageTree.tsx); the composer, Settings and the toast draw into hosts of their own (island.ts).
import type { ComponentChild, VNode } from 'preact';
import { mount, unmount } from './island.js';

/** A view's top bar alone in its box, so its sticky position has no room to move (shell.css). */
export function barFrame(bar: VNode): ComponentChild {
  return <div class="bar-frame">{bar}</div>;
}

/** A sash's least and most width, in pixels. */
export interface Span {
  readonly min: number;
  readonly max: number;
}

/** The frame's hosts, as the shell drew them. */
export interface Frame {
  /** The list's column, or its drawer. */
  readonly side: HTMLElement;
  readonly sideHead: HTMLElement;
  readonly list: HTMLElement;
  /** The invitation to add Volant Code to the home screen, over the list's bottom. */
  readonly installInvite: HTMLElement;
  /** The list's sash, and the open drawer's. */
  readonly sideSash: HTMLElement;
  readonly drawerSash: HTMLElement;
  /** The left icon strip (always visible outside the phone's layout), the phone's bottom navigation bar, and the open drawer's backdrop. */
  readonly iconStrip: HTMLElement;
  readonly phoneBar: HTMLElement;
  readonly backdrop: HTMLElement;
  /** The conversation's column: its header, pane, note and composer. */
  readonly main: HTMLElement;
  readonly head: HTMLElement;
  readonly panel: HTMLElement;
  readonly note: HTMLElement;
  readonly composer: HTMLElement;
  readonly chatSash: HTMLElement;
  /** The History and Artifacts column's strip and pane. */
  readonly detailHead: HTMLElement;
  readonly detailBody: HTMLElement;
  /** The list's banner and the conversation's, which say the page is offline. */
  readonly banners: readonly HTMLElement[];
  readonly listDialog: HTMLElement;
  readonly dialog: HTMLElement;
  readonly statesDialog: HTMLElement;
  /** A reply's pictures over the page (lightbox.tsx). */
  readonly lightbox: HTMLElement;
  readonly connection: HTMLElement;
  readonly toast: HTMLElement;
  readonly settings: HTMLElement;
  /** The hold-to-talk button's place, the screen's bottom right corner in every layout; on a phone just above the bottom navigation bar. */
  readonly holdTalk: HTMLElement;
  /** The background image's layer, under everything (pageBackground.tsx). */
  readonly pageBackground: HTMLElement;
}

/**
 * The frame: the background image's layer; the left icon strip; the list's column with its header, banner, list, the install invitation and the drawer's sash; the list's sash and the open
 * drawer's backdrop; the conversation's header, banner, pane, note and composer; the conversation's sash; the History and Artifacts column; the phone's bottom
 * bar; the hold-to-talk button; the list header's dialog, the page's dialog, History's States dialog, the lightbox, the connection screen, the live region, the toast and Settings.
 */
export function Shell({ side, chat }: { side: Span; chat: Span }): VNode {
  return (
    <>
      <div id="page-background" hidden></div>
      <nav class="icon-strip" aria-label="Navigation"></nav>
      <aside class="side">
        <div class="side-head"></div>
        <div class="conn-banner-host"></div>
        <div id="list"></div>
        {/* The invitation to add Volant Code to the home screen, over the list's bottom (installInvite.tsx). */}
        <div id="install-invite"></div>
        <div class="sash drawer-sash" role="separator" aria-orientation="vertical" aria-label="Work items width" aria-controls="list" tabindex={0} aria-valuemin={side.min} aria-valuemax={side.max} title="Drag to resize; double-click to reset"></div>
      </aside>
      <div class="sash side-sash" role="separator" aria-orientation="vertical" aria-label="Work items width" aria-controls="list" tabindex={0} aria-valuemin={side.min} aria-valuemax={side.max} title="Drag to resize; double-click to reset"></div>
      <div class="drawer-backdrop" aria-hidden="true"></div>
      <main class="main">
        <div id="head"></div>
        <div class="conn-banner-host"></div>
        <div id="panel" class="scroll"></div>
        <div id="note"></div>
        <div id="composer" hidden></div>
      </main>
      <div class="sash chat-sash" role="separator" aria-orientation="vertical" aria-label="Conversation width" aria-controls="panel" tabindex={0} aria-valuemin={chat.min} aria-valuemax={chat.max} title="Drag to resize; double-click to reset"></div>
      <aside id="detail" class="detail" aria-label="Side panel">
        <div class="detail-head"></div>
        <div class="detail-body scroll"></div>
      </aside>
      <nav class="bottom-bar" aria-label="Navigation"></nav>
      {/* The hold-to-talk button in the screen's bottom right corner (holdToTalk.tsx), over the panes, under menus, the drawer and dialogs. */}
      <div id="hold-talk"></div>
      <div id="list-dialog"></div>
      <div id="dialog"></div>
      <div id="states-dialog"></div>
      <div id="lightbox"></div>
      <div id="connection"></div>
      <div class="live" aria-live="polite"></div>
      {/* The toast over the page (toast.tsx): every refusal and failure, a copy that worked and the needs-you message. */}
      <div id="toast"></div>
      {/* Settings over the whole page (settings.tsx). */}
      <div id="settings"></div>
    </>
  );
}

/** Draws the shell into the page's root, which starts empty even after another page, and gives its hosts. */
export function drawShell(root: HTMLElement, side: Span, chat: Span): Frame {
  unmount(root);
  root.replaceChildren();
  mount(root, <Shell side={side} chat={chat} />);

  const host = (selector: string): HTMLElement => root.querySelector<HTMLElement>(`:scope > ${selector}`)!;
  const main = host('.main');
  const sideColumn = host('.side');
  const detail = host('#detail');

  return {
    side: sideColumn,
    sideHead: sideColumn.querySelector<HTMLElement>('.side-head')!,
    list: sideColumn.querySelector<HTMLElement>('#list')!,
    installInvite: sideColumn.querySelector<HTMLElement>('#install-invite')!,
    sideSash: host('.side-sash'),
    drawerSash: sideColumn.querySelector<HTMLElement>('.drawer-sash')!,
    iconStrip: host('.icon-strip'),
    phoneBar: host('.bottom-bar'),
    backdrop: host('.drawer-backdrop'),
    main,
    head: main.querySelector<HTMLElement>('#head')!,
    panel: main.querySelector<HTMLElement>('#panel')!,
    note: main.querySelector<HTMLElement>('#note')!,
    composer: main.querySelector<HTMLElement>('#composer')!,
    chatSash: host('.chat-sash'),
    detailHead: detail.querySelector<HTMLElement>('.detail-head')!,
    detailBody: detail.querySelector<HTMLElement>('.detail-body')!,
    banners: [...root.querySelectorAll<HTMLElement>('.conn-banner-host')],
    listDialog: host('#list-dialog'),
    dialog: host('#dialog'),
    statesDialog: host('#states-dialog'),
    lightbox: host('#lightbox'),
    connection: host('#connection'),
    toast: host('#toast'),
    settings: host('#settings'),
    holdTalk: host('#hold-talk'),
    pageBackground: host('#page-background'),
  };
}
