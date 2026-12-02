// The embedded link tabs' kind (architecture.md § Embedded link tabs): a tab per link while the page has them, else the Browser tab, and the
// Browser pane the extension's frame shows in (iframeBrowser.ts).
import type { FrameLink, IframeBrowser } from './iframeBrowser.js';
import { hasSourceLogo, SourceLogo } from '../list/listHeader.js';
import { linkColor } from '../list/list.js';
import { fixedTab, MenuRow } from './strip.js';
import { FIT_REST } from './tabs.js';
import type { StripKind, TabKind, TabView } from './tabs.js';
import { routeWith } from '../shell/route.js';

/** A link tab's icon: its link kind's glyph in its pill's colour, the ticket's source's mark where the list has one, else the globe. */
function LinkIcon({ link }: { link: FrameLink }) {
  const { icon } = link;

  if (icon !== null && 'glyph' in icon) {
    return <span class={`codicon link-icon${icon.color === null ? '' : ' link-color'}`} style={linkColor(icon.color)} data-glyph={icon.glyph} aria-hidden="true" />;
  }

  return icon !== null && hasSourceLogo(icon.source) ? <SourceLogo kind={icon.source} enabled extra="link-icon" /> : <span class="codicon codicon-globe" aria-hidden="true" />;
}

/** An embedded link's tab, a tab of the strip itself, so the strip counts and sizes it as any other (page.css); its tooltip is its full name and URL. */
function LinkTab({ link, selected }: { link: FrameLink; selected: boolean }) {
  return (
    <span class={`tab artifact-tab link-tab${selected ? ' selected' : ''}`} role="presentation">
      <button class="tab-open" type="button" role="tab" data-action="iframe-open" data-url={link.url} title={`${link.name} · ${link.url}`} aria-selected={selected} tabindex={selected ? 0 : -1}><LinkIcon link={link} /><span class="tab-label">{link.label}</span></button>
      <button class="tab-close" type="button" data-action="iframe-close" data-url={link.url} aria-label={`Close ${link.name}`} title="Close" tabindex={selected ? 0 : -1}><span class="codicon codicon-close" aria-hidden="true" /></button>
    </span>
  );
}

/** What the link tabs read: the link tabs while the page has them, the link the Browser pane shows, and whether the Browser tab shows without them. */
export interface LinksStripInput {
  links(): readonly FrameLink[] | undefined;
  link(): string | null | undefined;
  browser(): boolean;
}

/** The embedded link tabs while the page has them, each with a close mark; else the Browser tab while the strip shows it. */
export function linksStrip(input: LinksStripInput): StripKind {
  return {
    tabs: (context) => {
      const links = input.links();

      if (links === undefined) {
        return input.browser() ? [fixedTab('browser', 'Browser', 'globe', context, FIT_REST)] : [];
      }

      return links.map((link): TabView => {
        const selected = context.shown === 'browser' && input.link() === link.url;

        return {
          id: `link:${link.url}`,
          fit: FIT_REST,
          selected,
          unread: false,
          closable: true,
          subject: link.url,
          tab: () => LinkTab({ link, selected }),
          row: () => <MenuRow attrs={{ 'data-action': 'iframe-open', 'data-url': link.url }} icon={<LinkIcon link={link} />} label={link.label} type="link" title={`${link.name} · ${link.url}`} />,
        };
      });
    },
  };
}

/** What the link tabs' kind does beyond its tabs: the embedded tabs, drawing the Browser pane, opening a link's tab, and choosing it. */
export interface LinksTabInput extends LinksStripInput {
  /** The embedded tabs, which the page sets up after its kinds. */
  iframe(): Pick<IframeBrowser, 'open' | 'select' | 'close' | 'selected'>;
  draw(host: HTMLElement): void;
  /** Opens a link's tab as no choice of the operator's, as `openLinkTab` does. */
  openLink(url: string): void;
  choose(): void;
  /** Whether the work item's links can show in embedded tabs. */
  useful(): boolean;
  /** Whether a work item opens on Browser whatever the operator chose to open on, while it is useful: one with no state yet, or with History closed. */
  ahead(): boolean;
  /** Whether a work item opens on Browser before any choice, in the column and in place of Chat: a useful one with no session yet, whose Chat is empty (PRD R109). */
  first(): boolean;
}

/** The link tabs' kind: one choice in both layouts, the link shown in the address (`u`), and the tab every work item opens on while chosen. */
export function linksKind(input: LinksTabInput): TabKind {
  return {
    ...linksStrip(input),
    id: 'browser',
    shows: () => input.browser(),
    pane: { draw: input.draw, classes: () => ['browser-pane'] },
    // An address from before link tabs had URLs names `browser`, with no URL, which shows the link tabs as they are.
    legacy: { browser: 'link' },
    open: (route) => {
      if (route.t !== 'link') return false;

      const url = route.with?.['u'];

      if (url !== undefined) {
        input.openLink(url);
      } else if (input.browser()) {
        input.choose();
      }

      return true;
    },
    route: () => ({ t: 'link', with: routeWith({ u: input.iframe().selected }) }),
    show: (tab) => {
      if (!input.iframe().open(tab.subject)) {
        input.iframe().select(tab.subject);
      }

      input.choose();
    },
    close: (tab) => input.iframe().close(tab.subject),
    everyLayout: true,
    saved: { openOn: 'browser' },
    opens: (openOn) => (openOn === 'browser' || input.ahead() ? input.useful() : openOn === null && input.first()),
    opensFolded: () => input.first(),
  };
}
