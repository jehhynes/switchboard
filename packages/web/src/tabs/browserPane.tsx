// The Browser pane (architecture.md § Embedded link tabs): the slot the extension's host shows the website frame over, with the ordinary page's
// toolbar, or, without the extension, the link offered in a browser tab and the extension's download.
import type { PageRow } from '@switchboard/shared/routes/listHeaderRoutes';
import type { VNode } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import type { IframeBrowser } from './iframeBrowser.js';
import { frameUrl } from './linkTab.js';
import type { LinksSlice } from './linksSlice.js';

/** What the Browser pane reads and does: the website frame, the links slice's extension answers, and the commands its buttons run. */
export interface BrowserPaneProps {
  iframe: Pick<IframeBrowser, 'ready' | 'hosted' | 'selected' | 'follow' | 'slot' | 'launch' | 'renew'>;
  links: Pick<LinksSlice, 'note' | 'reload' | 'launchError' | 'drawn'>;
  /** The row whose link tabs show: the work item's, or a pool ticket's; and whether its review links show. */
  row: PageRow | null;
  review: boolean;
  /** Opens a link in a browser tab. */
  external(url: string): void;
  /** Offers the extension's download. */
  getExtension(): void;
}

const SIGN_IN = 'Open with sign-in support to use these tabs inside Switchboard.';

/**
 * The Browser pane for `row`: once the extension answered, the website frame's slot, which the pane gives the frame while it shows, and on the
 * ordinary page a toolbar to open the link in a browser tab or with sign-in support, saying why a launch failed; before that, why the frame
 * cannot show, with the link in a browser tab, the extension's download and Retry, or Reload page once the page must reload.
 */
export function BrowserPane({ iframe, links, row, review, external, getExtension }: BrowserPaneProps): VNode {
  const ready = iframe.ready;
  /** What the toolbar says: why the last launch failed, kept until another fails or the frame is let go, as while the extension does not answer. */
  const said = useRef(SIGN_IN);
  const launchError = links.launchError();

  if (!ready) {
    said.current = SIGN_IN;
  } else if (launchError !== null) {
    said.current = launchError;
  }

  // The tabs follow the row shown, and a link opened for it is selected.
  useLayoutEffect(() => {
    if (ready) {
      iframe.follow(row, review);
      links.drawn();
    }
  });

  if (!ready) {
    const url = iframe.selected;
    const reload = links.reload();

    return (
      <>
        <p class="empty">{links.note()}</p>
        <div class="iframe-actions">
          {!reload && frameUrl(url) ? (
            <button type="button" onClick={() => external(url)}>
              Open in a browser tab
            </button>
          ) : null}
          {reload ? null : (
            <button type="button" onClick={getExtension}>
              Get the browser extension
            </button>
          )}
          <button type="button" onClick={() => (links.reload() ? location.reload() : void iframe.renew())}>
            {reload ? 'Reload page' : 'Retry'}
          </button>
        </div>
      </>
    );
  }

  return (
    <section class={iframe.hosted ? 'iframe-browser hosted' : 'iframe-browser'}>
      {iframe.hosted ? null : (
        <div class="iframe-toolbar">
          <button type="button" onClick={() => external(iframe.selected)}>
            Open in a browser tab
          </button>
          <p class="iframe-warning">{said.current}</p>
          <button type="button" onClick={() => iframe.launch(row?.workItemId ?? null, iframe.selected)}>
            Open with sign-in support
          </button>
        </div>
      )}
      <Slot iframe={iframe} />
    </section>
  );
}

/** The website frame's slot, given to the frame while it is on the page. */
function Slot({ iframe }: { iframe: Pick<IframeBrowser, 'slot'> }): VNode {
  const slot = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    iframe.slot(slot.current);
    return () => iframe.slot(null);
  }, []);

  return <div class="iframe-slot" ref={slot}></div>;
}
