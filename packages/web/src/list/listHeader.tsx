// The list's header: its title row of source icons, the auto-start switch, the bell, Search, New session, More actions and the
// pin, which never wraps (headerFit.ts), and the search row under it, with their menus (menu.tsx), each holding whether it is open; the search,
// the dialogs and the sources are the server's and the slices'.
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { SourceIcon, ThemeColor, NoticeAction, PageHeader, SourceGroup } from '@volant/shared/routes/listHeaderRoutes';
import { AUTO_START_SET, NOTICE_DISMISS, SOURCE_SET, SOURCES_POLL } from '@volant/shared/routes/listHeaderRoutes';
import type { HeldSessions } from '../console/heldSessions.js';
import { call } from '../connection/call.js';
import type { Post } from '../connection/call.js';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import { ConnectionDot } from '../connection/connectionView.js';
import type { Settings } from '../settings/settings.js';
import type { Toast } from '../shell/toast.js';
import type { RestartHolder } from './holderRestart.js';
import type { ListSlice } from './listSlice.js';
import type { NewSession } from './newSession.js';
import { useHeaderFit } from './headerFit.js';
import { bellShows, NoticeBell } from './noticeBell.js';
import { Menu } from '../shell/menu.js';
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
function SourceRow({ name, enabled, turn, children }: { name: string; enabled: boolean; turn(name: string): void; children: ComponentChildren }) {
  return (
    <button type="button" class="menu-row" role="menuitemcheckbox" aria-checked={enabled} data-action="list-source-entry" data-source={name} onClick={() => turn(name)}>
      <Gutter checked={enabled} />
      {children}
    </button>
  );
}

/**
 * A source kind's header icon: its logo, grey while every source of the kind is off, and the server's tooltip. With one source a
 * click turns it on or off; with several it opens a menu with a check row per source, which stays open so several can change.
 */
function SourceButton({ group, turn }: { group: SourceGroup; turn(name: string): void }) {
  const attrs = { 'data-key': `source-${group.kind}` };
  const logo = <SourceLogo enabled={group.enabled} icon={group.icon} />;

  if (group.sources.length < 2) {
    const one = group.sources[0];

    return (
      <div class="menu-anchor" {...attrs}>
        <button type="button" class="icon source-toggle" data-action="list-source" data-kind={group.kind} aria-pressed={group.enabled} title={group.title} aria-label={sourceName(group, one?.name ?? group.kind)} onClick={() => one !== undefined && turn(one.name)}>
          {logo}
        </button>
      </div>
    );
  }

  return (
    <Menu
      class="menu-anchor"
      attrs={attrs}
      button={(open, toggle) => (
        <button type="button" class="icon source-toggle" data-action="list-source" data-kind={group.kind} aria-haspopup="menu" aria-expanded={open} title={group.title} aria-label={group.label ?? group.kind} onClick={toggle}>
          {logo}
        </button>
      )}
    >
      {() => (
        <ul class="glass menu source-menu" role="menu" aria-label={`${group.label ?? group.kind} sources`}>
          {group.sources.map((one) => (
            <li role="none">
              <SourceRow name={one.name} enabled={one.enabled} turn={turn}>
                <span class="title">{one.name}</span>
              </SourceRow>
            </li>
          ))}
        </ul>
      )}
    </Menu>
  );
}

/** A folded source kind's icon (`.sources-folded`, list.css): drawn as its button is, out of sight, so the header measures what it would need. */
function SourceStandIn({ group }: { group: SourceGroup }) {
  return (
    <div class="menu-anchor">
      <button type="button" class="icon source-toggle" tabIndex={-1}>
        <SourceLogo enabled={group.enabled} icon={group.icon} />
      </button>
    </div>
  );
}

/** How long the switch shows a press the server has taken before its list header, which carries the change, arrives. */
const AUTO_START_PENDING_MS = 5_000;

/**
 * The auto-start switch (`sessions.autoStart`): on, work from triage or a schedule starts by itself; off, it waits in Not started. A slide
 * toggle with no label, whose knob carries run-all while on and debug-pause while off; the tooltip names it and its state. A press slides it
 * at once, before the server's next header confirms it; a refusal, or no header within {@link AUTO_START_PENDING_MS}, slides it back to the
 * server's value.
 */
function AutoStartSwitch({ on, set }: { on: boolean; set(on: boolean): Promise<boolean> }) {
  const [pending, setPending] = useState<boolean | null>(null);
  const shown = pending ?? on;

  useEffect(() => {
    if (pending === null) return undefined;
    if (pending === on) {
      setPending(null);
      return undefined;
    }

    const timer = setTimeout(() => setPending(null), AUTO_START_PENDING_MS);

    return () => clearTimeout(timer);
  }, [pending, on]);

  const press = (): void => {
    const next = !shown;

    setPending(next);
    void set(next).then((taken) => {
      if (!taken) setPending((current) => (current === next ? null : current));
    });
  };

  return (
    <button
      type="button"
      class="icon auto-start"
      role="switch"
      aria-checked={shown}
      aria-label="Auto-start"
      data-action="list-auto-start"
      title={shown ? 'Auto-start is on: new work starts by itself' : 'Auto-start is off: new work waits in Not started'}
      onClick={press}
    >
      <span class="auto-start-track" aria-hidden="true">
        <span class={`auto-start-knob codicon codicon-${shown ? 'run-all' : 'debug-pause'}`}></span>
      </span>
    </button>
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
  turn(name: string): void;
  toggleItemNumbers(): void;
  poll(): void;
}

/**
 * More actions: Show item numbers and Check sources now. On a phone, and in a header too narrow for them (`folded`), the source icons come
 * first as a check row per source.
 */
function MoreMenu({ header, folded, showItemNumbers, actions }: { header: PageHeader | null; folded: boolean; showItemNumbers: boolean; actions: MoreActions }) {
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
    <ul class={`glass menu more-menu${folded ? ' folded' : ''}`} role="menu" aria-label="More actions">
      {sources.length === 0 ? null : [...sources, <Separator classes="menu-separator more-source" />]}
      <li role="none">
        <button type="button" class="menu-row" role="menuitemcheckbox" aria-checked={showItemNumbers} data-action="list-item-numbers" onClick={actions.toggleItemNumbers}>
          <Gutter checked={showItemNumbers} />
          <span class="title">Show item numbers</span>
        </button>
      </li>
      <Separator />
      <MoreRow action="list-poll" icon="refresh" label="Check sources now" run={actions.poll} />
    </ul>
  );
}

export interface ListHeaderProps {
  /** The server's latest list header and list; the search takes a key of a listed row at once. */
  list: Pick<ListSlice, 'get'>;
  /** The connection's dot beside the title, and whether the page is this computer's, which offers Restart and resume. */
  connection: Pick<ConnectionSlice, 'dot' | 'local'>;
  now: number;
  /** Whether the list is pinned, for the pin button at the header's end; left out, the header has no pin. */
  pinned?: boolean | undefined;
  /** The pin button: unpins the list into the drawer if it is pinned as it is pressed, else pins it as a column. */
  togglePin(): void;
  /** Whether the list shows ticket and link numbers on this device. */
  showItemNumbers: boolean;
  /** Toggles whether the list shows ticket and link numbers on this device. */
  toggleItemNumbers(): void;
  search: ListSearch;
  newSession: NewSession;
  held: HeldSessions;
  restart: RestartHolder;
  /** Posts a page command with the page key. */
  post: Post;
  /** The page's toast, which shows why the header's action failed. */
  toast: Pick<Toast, 'refuse'>;
  /** Settings, which a notice opens. */
  settings: Pick<Settings, 'open'>;
}

/**
 * The header: one title row, the title taking what is left and ending in an ellipsis, then the source icons and the auto-start switch at the
 * left, and the bell, Search, New session, More actions and the pin at the right; and the box and the searched range under it while the search
 * is open. A row too narrow for the source icons moves them to More actions, as a phone's does (`useHeaderFit`). Each menu is a `Menu`, which
 * holds whether it is open and takes its keys.
 */
export function ListHeader({ list, connection, now, pinned, togglePin, showItemNumbers, toggleItemNumbers, search, newSession, held, restart, post, toast, settings }: ListHeaderProps) {
  const toggleButton = useRef<HTMLButtonElement>(null);
  const row = useRef<HTMLDivElement>(null);
  const fit = useHeaderFit(row, () => row.current?.querySelector<HTMLElement>('.more-actions') ?? null);
  const box = useRef<HTMLInputElement>(null);
  /** What takes the focus once the header has drawn the box shown or hidden (`setSearch`). */
  const focusNext = useRef<{ readonly current: HTMLElement | null } | null>(null);
  const { header } = list.get();
  const local = connection.local();
  const refused = toast.refuse;
  const openSettings = (page?: string): void => settings.open(page);
  const sources = header?.sources ?? [];
  const searched = search.get();
  /** Runs a server command; its refusal shows in the toast. */
  const command = async (run: () => Promise<{ failed: { body: Record<string, unknown> } } | { value: unknown }>, failed: string): Promise<boolean> => {
    refused(null);

    const answer = await run();

    if ('failed' in answer) {
      refused(String(answer.failed.body['error'] ?? failed));
      return false;
    }

    return true;
  };
  /** Turns one source to the other of what the list holds for it now; the server's next list shows the change. */
  const turn = (name: string): void => {
    const held = list.get().header?.sources.flatMap((group) => group.sources).find((one) => one.name === name);

    if (held !== undefined) void command(() => call(post, SOURCE_SET, { name, enabled: !held.enabled }), 'The source was not changed.');
  };
  /** Sets auto-start for every device; the server's next list header shows the change. Whether the server took it. */
  const setAutoStart = (enabled: boolean): Promise<boolean> => command(() => call(post, AUTO_START_SET, { enabled }), 'Auto-start was not changed.');
  const poll = (): void => void command(() => call(post, SOURCES_POLL, {}), 'The sources were not checked.');
  /** The bell's × or Dismiss all: the server keeps it for every device and its next list leaves the notice out. */
  const dismiss = (id: string | null): void => void command(() => call(post, NOTICE_DISMISS, id === null ? { all: true } : { id }), 'The notice was not dismissed.');
  const act = (action: NoticeAction): void => {
    if (action.kind === 'holder-restart') restart.open();
    else if (action.kind === 'settings') openSettings();
    else if (action.kind === 'held') held.open();
    else if (action.kind === 'poll') poll();
  };
  /** Shows or hides the box, which takes the focus as it shows; hiding it clears the search and gives the focus back to Search. */
  const setSearch = (open: boolean): void => {
    search.setOpen(open);
    focusNext.current = open ? box : toggleButton;
  };

  useLayoutEffect(() => {
    const next = focusNext.current;

    focusNext.current = null;
    next?.current?.focus();
  });
  /** Escape in the box closes the search. */
  const keyDown = (event: KeyboardEvent): void => {
    if (event.key === 'Escape' && event.target === box.current && !event.defaultPrevented) {
      event.stopPropagation();
      setSearch(false);
    }
  };

  return (
    <>
      {/* The bar alone in its box, so its sticky position has no room to move (shell.css). */}
      <div class="bar-frame">
        <div ref={row} class={`list-header${fit.folded ? ' sources-folded' : ''}${fit.narrowed === null ? '' : ' narrowed'}`}>
          {/* Shown only in the phone's layout (list.css), where the list is its own view and no window title names the app. */}
          <span class="list-title">
            <img class="list-title-icon" src="icons/icon-16.png" srcset="icons/icon-32.png 2x, icons/icon-48.png 3x" alt="" width="16" height="16" />
            <span class="list-title-text">Volant Code</span>
            <ConnectionDot dot={connection.dot()} />
          </span>
          {/* Folded, stand-ins out of sight keep the icons' width measured; their menus close as the buttons go. */}
          {sources.length === 0 ? null : (
            <div class="header-sources" aria-hidden={fit.folded ? 'true' : undefined} inert={fit.folded}>
              {sources.map((group) => (fit.folded ? <SourceStandIn key={group.kind} group={group} /> : <SourceButton key={group.kind} group={group} turn={turn} />))}
            </div>
          )}
          {/* Ends the header's left part: what follows keeps to the right (list.css). */}
          {header === null ? null : <AutoStartSwitch on={header.autoStart} set={setAutoStart} />}
          {sources.length === 0 ? null : <span class="header-separator" aria-hidden="true"></span>}
          <NoticeBell header={header} local={local} now={now} act={act} dismiss={dismiss} />
          <button ref={toggleButton} type="button" class="icon search-toggle" data-action="list-search" aria-pressed={searched.open} title="Search" aria-label="Search" onClick={() => setSearch(!search.get().open)}>
            <span class="codicon codicon-search" aria-hidden="true"></span>
          </button>
          <button type="button" class="icon" data-action="list-new-session" title="New session" aria-label="New session" onClick={() => void newSession.open()}>
            <span class="codicon codicon-add" aria-hidden="true"></span>
          </button>
          <Menu
            class="menu-anchor"
            attrs={{ 'data-key': 'more' }}
            button={(open, toggle) => (
              <button type="button" class="icon more-actions" data-action="list-more" aria-haspopup="menu" aria-expanded={open} title="More actions" aria-label="More actions" onClick={toggle}>
                <span class="codicon codicon-ellipsis" aria-hidden="true"></span>
              </button>
            )}
          >
            {(close) => {
              /** A row that is done with the menu closes it first. */
              const then = (run: () => void) => (): void => {
                close();
                run();
              };

              return (
                <MoreMenu
                  header={header}
                  folded={fit.folded}
                  showItemNumbers={showItemNumbers}
                  actions={{
                    turn,
                    toggleItemNumbers,
                    poll: then(poll),
                  }}
                />
              );
            }}
          </Menu>
          {/* Outside the phone's layout (list.css), as VS Code's pin: pinned, the list is a column; unpinned, a drawer. Left out where it changes nothing (pageTree.tsx). */}
          {pinned === undefined ? null : (
            <button type="button" class="icon list-pin" data-action="list-pin" title={pinned ? 'Unpin list' : 'Pin list'} aria-label={pinned ? 'Unpin list' : 'Pin list'} aria-controls="list" onClick={togglePin}>
              <span class={`codicon codicon-${pinned ? 'pinned' : 'pin'}`} aria-hidden="true"></span>
            </button>
          )}
        </div>
      </div>
      {/* The box and the searched range under the title row while the search is open. */}
      {searched.open ? (
        <div class="search-row" onKeyDown={keyDown}>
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
              onInput={(event) => search.type(event.currentTarget.value)}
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
          <Menu
            class="menu-anchor"
            button={(open, toggle) => (
              <button type="button" class="search-range" data-action="list-range" aria-haspopup="menu" aria-expanded={open} title="Choose how far back to search" aria-label={`Search range: ${RANGES[searched.range]}`} onClick={toggle}>
                <span>{RANGES[searched.range]}</span>
                <span class="codicon codicon-chevron-down" aria-hidden="true"></span>
              </button>
            )}
          >
            {(close) => (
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
                        close(true);
                        search.setRange(index);
                      }}
                    >
                      <Gutter checked={index === searched.range} />
                      <span class="title">{label}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </Menu>
        </div>
      ) : null}
    </>
  );
}
