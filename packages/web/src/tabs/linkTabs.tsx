// The embedded link tabs' kind: a tab per link while the page has them, else the Browser tab, and the
// Browser pane the extension's frame shows in (iframeBrowser.ts).
import type { IframeBrowser } from './iframeBrowser.js';
import type { FrameLink } from './linkTab.js';
import { SourceLogo } from '../list/listHeader.js';
import type { SourceIcon } from '@volant/shared/routes/listHeaderRoutes';
import { linkColor } from '../list/list.js';
import { fixedTab, MenuRow } from './strip.js';
import { FIT_REST } from './tabs.js';
import type { StripKind, TabKind, TabPane, TabView } from './tabs.js';
import { routeWith } from '../shell/route.js';

/** A link tab's icon: its link kind's SVG or glyph in its colour, the ticket's source kind's declared logo where it has one (`icons`), else the globe. */
function LinkIcon({ link, icons }: { link: FrameLink; icons: Readonly<Record<string, SourceIcon>> }) {
  const { icon } = link;

  if (icon !== null && 'svg' in icon) {
    return <SourceLogo icon={icon.svg} enabled extra="link-icon" />;
  }

  if (icon !== null && 'glyph' in icon) {
    return <span class={`codicon link-icon${icon.color === null ? '' : ' link-color'}`} style={linkColor(icon.color)} data-glyph={icon.glyph} aria-hidden="true" />;
  }

  const logo = icon === null ? undefined : icons[icon.source];

  return logo !== undefined ? <SourceLogo icon={logo} enabled extra="link-icon" /> : <span class="codicon codicon-globe" aria-hidden="true" />;
}

/** An embedded link's tab, a tab of the strip itself, so the strip counts and sizes it as any other (tabs.css); its tooltip is its full name and URL. */
function LinkTab({ link, selected, icons, input }: { link: FrameLink; selected: boolean; icons: Readonly<Record<string, SourceIcon>>; input: LinksStripInput }) {
  return (
    <span class={`tab artifact-tab link-tab${selected ? ' selected' : ''}`} role="presentation">
      <button class="tab-open" type="button" role="tab" data-action="iframe-open" data-url={link.url} title={`${link.name} · ${link.url}`} aria-selected={selected} tabindex={selected ? 0 : -1} onClick={() => input.open(link.url)}><LinkIcon link={link} icons={icons} /><span class="tab-label">{link.label}</span></button>
      <button class="tab-close" type="button" data-action="iframe-close" data-url={link.url} aria-label={`Close ${link.name}`} title="Close" tabindex={selected ? 0 : -1} onClick={() => input.close(link.url)}><span class="codicon codicon-close" aria-hidden="true" /></button>
    </span>
  );
}

/** What the link tabs read: the link tabs while the page has them, the link the Browser pane shows, and whether the Browser tab shows without them. */
export interface LinksStripInput {
  links(): readonly FrameLink[] | undefined;
  link(): string | null | undefined;
  browser(): boolean;
  /** The source kinds' declared logos by kind (list.tsx `sourceIcons`). */
  icons(): Readonly<Record<string, SourceIcon>>;
  /** A link's tab or More row chosen, and its close mark. */
  open(url: string): void;
  close(url: string): void;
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
          tab: () => LinkTab({ link, selected, icons: input.icons(), input }),
          row: () => <MenuRow attrs={{ 'data-action': 'iframe-open', 'data-url': link.url }} icon={<LinkIcon link={link} icons={input.icons()} />} label={link.label} type="link" title={`${link.name} · ${link.url}`} onClick={() => input.open(link.url)} />,
        };
      });
    },
  };
}

/** What the link tabs' kind does beyond its tabs: the embedded tabs, drawing the Browser pane, opening a link's tab, and choosing it. */
export interface LinksTabInput extends LinksStripInput {
  /** The embedded tabs, which the page sets up after its kinds. */
  iframe(): Pick<IframeBrowser, 'open' | 'select' | 'close' | 'selected'>;
  Pane: TabPane['Pane'];
  /** Opens a link's tab as no choice of the operator's, as `openLinkTab` does. */
  openLink(url: string): void;
  choose(): void;
  /** Whether the work item's links can show in embedded tabs. */
  useful(): boolean;
  /** Whether a work item opens on Browser while it is useful, not only before any choice (`first`): one with no state yet, or with History closed. */
  ahead(): boolean;
  /** Whether a work item opens on Browser before any choice, in the column and in place of Chat: a useful one with no session yet, whose Chat is empty. */
  first(): boolean;
}

/** The link tabs' kind: one choice in both layouts, the link shown in the address (`u`), and a tab a work item opens on. */
export function linksKind(input: LinksTabInput): TabKind {
  return {
    ...linksStrip(input),
    id: 'browser',
    shows: () => input.browser(),
    pane: { Pane: input.Pane, classes: () => ['browser-pane'] },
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
    saved: 'clears',
    opens: () => (input.ahead() ? input.useful() : input.first()),
    opensFolded: () => input.first(),
  };
}
