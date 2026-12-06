// The list's header (architecture.md § Web page, List header): its title row of source icons, the bell, Search, New session, More actions and the
// pin, and the search row under it, with their menus. Which menu is open is the header's own state; the search, the dialogs and the sources are
// the server's and the slices'.
import type { ComponentChildren } from 'preact';
import { useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { SourceIcon, ThemeColor } from '@switchboard/core';
import type { NoticeAction, PageGroup, PageHeader, SourceGroup } from '@switchboard/protocol';
import { NOTICE_DISMISS, SOURCE_SET, SOURCES_POLL } from '@switchboard/protocol/listHeaderRoutes';
import type { HeldSessions } from '../console/heldSessions.js';
import { call } from '../connection/call.js';
import type { Post } from '../connection/call.js';
import { ConnectionDot } from '../connection/connectionView.js';
import type { DotView } from '../connection/connectionView.js';
import type { HeaderDialog } from './headerDialog.js';
import type { RestartHolder } from './holderRestart.js';
import type { NewSession } from './newSession.js';
import { bellShows, NoticeBell } from './noticeBell.js';
import { MENU_MAX_WIDTH, placeMenus } from '../shell/menuPlace.js';
import { RANGES } from './search.js';
import type { ListSearch } from './search.js';

/** A colour as dark and light CSS properties named `prefix`: one colour serves both themes. */
export function themeColor(prefix: string, color: string | ThemeColor | undefined): Record<string, string> {
  if (color === undefined) return {};
  const { dark, light } = typeof color === 'string' ? { dark: color, light: color } : color;

  return { [`--${prefix}-dark`]: dark, [`--${prefix}-light`]: light };
}

/** A source kind's declared logo (`SourceIcon`), grey while off, with `extra` classes; a kind without one shows a plug, so its button is never blank. */
export function SourceLogo({ icon, enabled, extra = '' }: { icon: SourceIcon | undefined; enabled: boolean; extra?: string }) {
  const state = `${enabled ? '' : ' off'}${extra === '' ? '' : ` ${extra}`}`;

  if (icon === undefined) {
    return <span class={`codicon codicon-plug source-logo${state}`} aria-hidden="true"></span>;
  }

  const paint = icon.outline
    ? { fill: 'none', stroke: 'currentColor', 'stroke-width': '1.3', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'vector-effect': 'non-scaling-stroke' }
    : { fill: 'currentColor', ...(icon.fillRule === 'evenodd' ? { 'fill-rule': 'evenodd' } : {}) };
  const style = { ...themeColor('source', icon.color), ...(icon.width === undefined ? {} : { '--source-icon-width': `${icon.width}px` }) };

  return (
    <svg class={`source-logo${icon.color === undefined ? '' : ' source-color'}${icon.width === undefined ? '' : ' wide'}${state}`} style={Object.keys(style).length === 0 ? undefined : style} viewBox={icon.viewBox} aria-hidden="true" focusable="false">
      <path {...(paint as Record<string, string>)} d={icon.path} />
    </svg>
  );
}

/** A menu row's left gutter: a check mark for a checked row, or nothing, as the page's other menus draw it. */
function Gutter({ checked }: { checked: boolean }) {
  return <span class="menu-gutter" aria-hidden="true">{checked ? <span class="codicon codicon-check"></span> : null}</span>;
}

/** A source as the header and More name it: its kind's label, such as GitHub, with the source's own name when the kind has several. */
function sourceName(group: SourceGroup, name: string): string {
  return group.sources.length > 1 ? `${group.label ?? group.kind}: ${name}` : (group.label ?? name);
}

/** A check row of a source, which turns it on or off. */
function SourceRow({ name, enabled, turn, children }: { name: string; enabled: boolean; turn(name: string, enabled: boolean): void; children: ComponentChildren }) {
  return (
    <button type="button" class="menu-row" role="menuitemcheckbox" aria-checked={enabled} data-action="list-source-entry" data-source={name} onClick={() => turn(name, !enabled)}>
      <Gutter checked={enabled} />
      {children}
    </button>
  );
}

/**
 * A source kind's header icon (PRD R3, R71): its logo, grey while every source of the kind is off, and the server's tooltip. With one source a
 * click turns it on or off; with several it opens a menu with a check row per source, which stays open so several can change.
 */
function SourceButton({ group, open, toggle, turn }: { group: SourceGroup; open: boolean; toggle(event: MouseEvent): void; turn(name: string, enabled: boolean): void }) {
  const several = group.sources.length > 1;
  const name = several ? (group.label ?? group.kind) : sourceName(group, group.sources[0]?.name ?? group.kind);
  const state = several ? { 'aria-haspopup': 'menu' as const, 'aria-expanded': open } : { 'aria-pressed': group.enabled };

  return (
    <div class="menu-anchor" data-key={`source-${group.kind}`}>
      <button type="button" class="icon source-toggle" data-action="list-source" data-kind={group.kind} {...state} title={group.title} aria-label={name} onClick={toggle}>
        <SourceLogo enabled={group.enabled} icon={group.icon} />
      </button>
      {several && open ? (
        <ul class="glass menu source-menu" role="menu" aria-label={`${group.label ?? group.kind} sources`}>
          {group.sources.map((one) => (
            <li role="none">
              <SourceRow name={one.name} enabled={one.enabled} turn={turn}>
                <span class="title">{one.name}</span>
              </SourceRow>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

/** A More Actions row: its codicon in the gutter, then its label. */
function MoreRow({ action, icon, label, run }: { action: string; icon: string; label: string; run(): void }) {
  return (
    <li role="none">
      <button type="button" class="menu-row" role="menuitem" data-action={action} onClick={run}>
        <span class="menu-gutter" aria-hidden="true">
          <span class={`codicon codicon-${icon}`}></span>
        </span>
        <span class="title">{label}</span>
      </button>
    </li>
  );
}

const Separator = ({ classes = 'menu-separator' }: { classes?: string }) => <li class={classes} role="separator"></li>;

/** What More actions' rows do. */
interface MoreActions {
  turn(name: string, enabled: boolean): void;
  held(): void;
  poll(): void;
  reload(): void;
  log(): void;
  extension(): void;
  shortcut(): void;
  settings(page?: string): void;
}

/**
 * More actions (PRD R71), in groups: Held sessions; Check sources now, Reload page, Show server log and Get the browser extension…; then Pair a
 * device…, which opens Settings at Devices, and Settings…, on this computer's page only. On a phone, where the header has no room for them, the
 * source icons come first as a check row per source.
 */
function MoreMenu({ header, local, actions }: { header: PageHeader | null; local: boolean; actions: MoreActions }) {
  const sources = (header?.sources ?? []).flatMap((group) =>
    group.sources.map((one) => (
      <li role="none" class="more-source">
        <SourceRow name={one.name} enabled={one.enabled} turn={actions.turn}>
          <SourceLogo enabled={one.enabled} icon={group.icon} />
          <span class="title">{sourceName(group, one.name)}</span>
        </SourceRow>
      </li>
    )),
  );

  return (
    <ul class="glass menu more-menu" role="menu" aria-label="More actions">
      {sources.length === 0 ? null : [...sources, <Separator classes="menu-separator more-source" />]}
      <MoreRow action="list-later-held" icon="terminal" label="Held sessions" run={actions.held} />
      <Separator />
      <MoreRow action="list-poll" icon="refresh" label="Check sources now" run={actions.poll} />
      <MoreRow action="list-reload" icon="debug-restart" label="Reload page" run={actions.reload} />
      <MoreRow action="list-log" icon="output" label="Show server log" run={actions.log} />
      <MoreRow action="list-extension" icon="extensions" label="Get the browser extension…" run={actions.extension} />
      <MoreRow action="list-shortcut" icon="desktop-download" label="Download app shortcut…" run={actions.shortcut} />
      {local ? (
        <>
          <Separator />
          <MoreRow action="list-devices" icon="device-mobile" label="Pair a device…" run={() => actions.settings('devices')} />
          <MoreRow action="list-settings" icon="settings-gear" label="Settings…" run={() => actions.settings()} />
        </>
      ) : null}
    </ul>
  );
}

export interface ListHeaderProps {
  /** The server's latest list header and list; the search takes a key of a listed row at once. */
  header: PageHeader | null;
  groups: readonly PageGroup[];
  /** The connection's dot beside the title; none before the page first connected. */
  dot: DotView | null;
  /** Whether the page is this computer's, which offers Pair a device, Open Settings and Restart and resume; false on a paired device. */
  local: boolean;
  now: number;
  /** Whether the list is pinned, for the pin button at the header's end; left out, the header has no pin. */
  pinned?: boolean | undefined;
  /** The pin button: pins the list as a column, or unpins it into the drawer. */
  pin(pinned: boolean): void;
  search: ListSearch;
  dialogs: HeaderDialog;
  newSession: NewSession;
  held: HeldSessions;
  restart: RestartHolder;
  /** Posts a page command with the page key. */
  post: Post;
  /** Shows why the header's action failed in the page's toast (toast.tsx), or hides a refusal shown there with null. */
  refused(text: string | null): void;
  /** Opens Settings (architecture.md § Web page), at `page` when given. */
  openSettings(page?: string): void;
  /** Reloads the page, for an installed app with no browser reload. */
  reload(): void;
}

/**
 * The header: one title row, the title taking what is left and ending in an ellipsis, then the source icons, the bell, Search, New session, More
 * actions and the pin; and the box and the searched range under it while the search is open. One menu is open at a time (`source:<kind>`,
 * `notices`, `more` or `range`); it closes on Escape, which gives the focus back to its button, on a press outside the header and when the
 * window loses the focus; Up and Down move between its rows.
 */
export function ListHeader({ header, groups, dot, local, now, pinned, pin, search, dialogs, newSession, held, restart, post, refused, openSettings, reload }: ListHeaderProps) {
  const [chosen, setMenu] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const bar = useRef<HTMLDivElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const toggleButton = useRef<HTMLButtonElement>(null);
  const box = useRef<HTMLInputElement>(null);
  const sources = header?.sources ?? [];
  const searched = search.get();
  // A kind's menu goes once the kind is gone or has one source; the bell's notices go with the bell.
  const menu = chosen?.startsWith('source:') === true ? ((sources.find((one) => `source:${one.kind}` === chosen)?.sources.length ?? 0) < 2 ? null : chosen) : chosen === 'notices' && !bellShows(header) ? null : chosen;

  if (menu !== chosen) {
    setMenu(menu);
  }

  const close = (): void => setMenu(null);
  const toggle = (name: string) => (event: MouseEvent): void => {
    opener.current = event.currentTarget as HTMLElement;
    setMenu(menu === name ? null : name);
  };
  /** Runs a server command; its refusal shows in the toast. */
  const command = async (run: () => Promise<{ failed: { body: Record<string, unknown> } } | { value: unknown }>, failed: string): Promise<void> => {
    refused(null);

    const answer = await run();

    if ('failed' in answer) {
      refused(String(answer.failed.body['error'] ?? failed));
    }
  };
  /** Turns one source on or off; the server's next list shows the change. */
  const turn = (name: string, enabled: boolean): void => void command(() => call(post, SOURCE_SET, { name, enabled }), 'The source was not changed.');
  const poll = (): void => {
    close();
    void command(() => call(post, SOURCES_POLL, {}), 'The sources were not checked.');
  };
  /** The bell's × or Dismiss all: the server keeps it for every device and its next list leaves the notice out. */
  const dismiss = (id: string | null): void => {
    if (id === null) close();
    void command(() => call(post, NOTICE_DISMISS, id === null ? { all: true } : { id }), 'The notice was not dismissed.');
  };
  const settings = (page?: string): void => {
    close();
    openSettings(page);
  };
  const openHeld = (): void => {
    close();
    held.open();
  };
  const show = (kind: 'log' | 'extension' | 'shortcut'): void => {
    close();
    dialogs.open(kind);
  };
  const act = (action: NoticeAction): void => {
    close();

    if (action.kind === 'holder-restart') restart.open();
    else if (action.kind === 'settings') settings();
    else if (action.kind === 'held') openHeld();
    else if (action.kind === 'poll') poll();
  };
  /** Shows or hides the box, which takes the focus as it shows; hiding it clears the search and gives the focus back to Search. */
  const setSearch = (open: boolean): void => {
    close();
    search.setOpen(open);
    (open ? box.current : toggleButton.current)?.focus();
  };
  const keyDown = (event: KeyboardEvent): void => {
    if (menu === null) {
      // Escape in the box closes the search.
      if (event.key === 'Escape' && event.target === box.current) {
        event.stopPropagation();
        setSearch(false);
      }

      return;
    }

    if (event.key === 'Escape') {
      event.stopPropagation();
      close();
      opener.current?.focus();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      // Up and Down move between the open menu's rows, as in the page's other menus.
      const rows = [bar.current, row.current].flatMap((one) => [...(one?.querySelectorAll<HTMLElement>('.menu .menu-row') ?? [])]);
      const at = rows.indexOf(document.activeElement as HTMLElement);

      if (rows.length > 0) {
        rows[at === -1 ? (event.key === 'ArrowDown' ? 0 : rows.length - 1) : Math.max(0, Math.min(rows.length - 1, at + (event.key === 'ArrowDown' ? 1 : -1)))]!.focus();
        event.preventDefault();
      }
    }
  };

  // The open menu is placed in the viewport after each draw of the header, which takes its place classes away (menuPlace.ts).
  useLayoutEffect(() => {
    if (menu === null) return;

    const view = { width: document.documentElement.clientWidth, height: document.documentElement.clientHeight };

    for (const host of [bar.current, row.current]) {
      if (host !== null) placeMenus(host, view, (one) => parseFloat(getComputedStyle(one as unknown as Element).maxWidth) || MENU_MAX_WIDTH);
    }
  });

  // An open menu closes on a press outside the header, and when the page's window loses the focus, as to a press in a website's frame (main.ts).
  useLayoutEffect(() => {
    if (menu === null) return;

    const outside = (event: Event): void => {
      if (!(event.target instanceof Node && (bar.current?.contains(event.target) === true || row.current?.contains(event.target) === true))) close();
    };

    document.addEventListener('pointerdown', outside);
    window.addEventListener('blur', close);

    return () => {
      document.removeEventListener('pointerdown', outside);
      window.removeEventListener('blur', close);
    };
  }, [menu]);

  return (
    <>
      {/* The bar alone in its box, so its sticky position has no room to move (shell.css, mechanics.md M176). */}
      <div class="bar-frame" ref={bar} onKeyDown={keyDown}>
        <div class="list-header">
          {/* Shown only in the phone's layout (list.css), where the list is its own view and no window title names the app. */}
          <span class="list-title">
            <img class="list-title-icon" src="switchboard-small.svg" alt="" width="16" height="16" />
            <span class="list-title-text">Switchboard</span>
            <ConnectionDot dot={dot} />
          </span>
          {sources.length === 0 ? null : (
            <>
              <div class="header-sources">
                {sources.map((group) => (
                  <SourceButton
                    key={group.kind}
                    group={group}
                    open={menu === `source:${group.kind}`}
                    turn={turn}
                    toggle={(event) => {
                      if (group.sources.length === 1) {
                        close();
                        turn(group.sources[0]!.name, !group.sources[0]!.enabled);
                      } else {
                        toggle(`source:${group.kind}`)(event);
                      }
                    }}
                  />
                ))}
              </div>
              <span class="header-separator" aria-hidden="true"></span>
            </>
          )}
          <NoticeBell header={header} local={local} now={now} open={menu === 'notices'} toggle={toggle('notices')} act={act} dismiss={dismiss} />
          <button ref={toggleButton} type="button" class="icon search-toggle" data-action="list-search" aria-pressed={searched.open} title="Search" aria-label="Search" onClick={() => setSearch(!searched.open)}>
            <span class="codicon codicon-search" aria-hidden="true"></span>
          </button>
          <button
            type="button"
            class="icon"
            data-action="list-new-session"
            title="New session"
            aria-label="New session"
            onClick={() => {
              close();
              void newSession.open(header?.repoRoots ?? []);
            }}
          >
            <span class="codicon codicon-add" aria-hidden="true"></span>
          </button>
          <div class="menu-anchor" data-key="more">
            <button type="button" class="icon more-actions" data-action="list-more" aria-haspopup="menu" aria-expanded={menu === 'more'} title="More actions" aria-label="More actions" onClick={toggle('more')}>
              <span class="codicon codicon-ellipsis" aria-hidden="true"></span>
            </button>
            {menu === 'more' ? (
              <MoreMenu
                header={header}
                local={local}
                actions={{
                  turn,
                  held: openHeld,
                  poll,
                  reload: () => {
                    close();
                    reload();
                  },
                  log: () => show('log'),
                  extension: () => show('extension'),
                  shortcut: () => show('shortcut'),
                  settings,
                }}
              />
            ) : null}
          </div>
          {/* Outside the phone's layout (list.css), as VS Code's pin: pinned, the list is a column; unpinned, a drawer. Left out where it changes nothing (main.ts). */}
          {pinned === undefined ? null : (
            <button type="button" class="icon list-pin" data-action="list-pin" title={pinned ? 'Unpin list' : 'Pin list'} aria-label={pinned ? 'Unpin list' : 'Pin list'} aria-controls="list" onClick={() => pin(!pinned)}>
              <span class={`codicon codicon-${pinned ? 'pinned' : 'pin'}`} aria-hidden="true"></span>
            </button>
          )}
        </div>
      </div>
      {/* The box and the searched range under the title row while the search is open. */}
      {searched.open ? (
        <div class="search-row" ref={row} onKeyDown={keyDown}>
          <div class="search-field">
            <input
              ref={box}
              type="search"
              class="search-box"
              placeholder="Search title, key, PR, playbook, branch"
              aria-label="Search"
              value={searched.query}
              autocomplete="off"
              spellcheck={false}
              onInput={(event) => search.type(event.currentTarget.value, groups)}
            />
            <button
              type="button"
              class="icon"
              data-action="list-search-clear"
              title="Clear search"
              aria-label="Clear search"
              onClick={() => {
                search.clear();
                box.current?.focus();
              }}
            >
              <span class="codicon codicon-close" aria-hidden="true"></span>
            </button>
          </div>
          <div class="menu-anchor">
            <button type="button" class="search-range" data-action="list-range" aria-haspopup="menu" aria-expanded={menu === 'range'} title="Choose how far back to search" aria-label={`Search range: ${RANGES[searched.range]}`} onClick={toggle('range')}>
              <span>{RANGES[searched.range]}</span>
              <span class="codicon codicon-chevron-down" aria-hidden="true"></span>
            </button>
            {menu === 'range' ? (
              <ul class="glass menu range-menu" role="menu" aria-label="Search range">
                {RANGES.map((label, index) => (
                  <li role="none">
                    <button
                      type="button"
                      class="menu-row"
                      role="menuitemradio"
                      aria-checked={index === searched.range}
                      data-action="list-range-pick"
                      data-range={String(index)}
                      onClick={() => {
                        close();
                        search.setRange(index);
                        opener.current?.focus();
                      }}
                    >
                      <Gutter checked={index === searched.range} />
                      <span class="title">{label}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>
        </div>
      ) : null}
    </>
  );
}
