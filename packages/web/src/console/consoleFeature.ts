// The Console feature (architecture.md § Web page, Console): its tab, and its pane, which mounts the console of the shown session and disposes it
// once no pane shows it; a change of layout moves the pane, and the console with it. The page reaches it only through what it returns.
import { h } from 'preact';
import { useLayoutEffect, useRef } from 'preact/hooks';
import { CONSOLE_INPUT } from '@switchboard/shared/routes/sessionInputRoutes';
import { call } from '../connection/call.js';
import type { Post } from '../connection/call.js';
import type { Answer } from '../connection/request.js';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import type { SessionSlice } from '../conversation/sessionSlice.js';
import { useAfterDraw } from '../shell/frame.js';
import type { TabCommands } from '../tabs/tabCommands.js';
import { consoleNote, hasConsole } from './consoleState.js';
import type { TabKind } from '../tabs/tabs.js';
import type { ConsoleOptions, MountedConsole } from './console.js';
import { consoleKind } from './consoleTab.js';

/** What the console's script, `console.js`, offers once loaded (architecture.md § Web page). */
export interface ConsoleModule {
  mount(host: HTMLElement, options: ConsoleOptions): MountedConsole;
}

/** The environment's and the shell's ports the Console feature takes. */
export interface ConsolePorts {
  /** Posts a page command (call.ts). */
  post: Post<Answer>;
  /** A new `opId` for a command. */
  newOp(): string;
  EventSource: new (url: string) => EventSource;
  /** Loads the console's script and styles (`loadConsole`); null when they cannot load. */
  load(): Promise<ConsoleModule | null>;
  /** Ends a console kept with the page. */
  signal: AbortSignal;
}

/** The Console feature as the page composes it: its tab kind, and its end of a console a pool ticket covered. */
export interface ConsoleFeature {
  readonly kind: TabKind;
  /** In the page's tree: a console kept while a pool ticket covered it ends once none covers it and its pane, drawn in the same draw, has not taken it back. */
  Covered(): null;
}

/** A line of text in the console's place. */
function emptyLine(text: string): HTMLElement {
  const line = document.createElement('p');

  line.className = 'empty';
  line.textContent = text;
  return line;
}

/** One console: its element, which a pane shows and the console's script draws in once loaded, and what is mounted there. */
interface Screen {
  readonly id: string;
  readonly host: HTMLElement;
  mounted: MountedConsole | null;
  ended: boolean;
}

/**
 * Builds the Console feature from its ports, the page key (connection slice), the scope and session shown (session slice), the tab choice, the
 * pool ticket shown (`pool`), and the kind the conversation's pane shows in place of a Console gone while that kind has something to show.
 */
export function consoleFeature(
  ports: ConsolePorts,
  connection: Pick<ConnectionSlice, 'key'>,
  session: Pick<SessionSlice, 'scope' | 'session'>,
  tabs: Pick<TabCommands, 'choose'>,
  pool: { shown(): string | null },
  fallback: TabKind,
): ConsoleFeature {
  let loading: Promise<ConsoleModule | null> | null = null;
  /** The console a pool ticket covers, kept for when its work item shows again, as the server keeps its stream. */
  let kept: Screen | null = null;
  /** Loads the console's script once, and again after a load that failed. */
  const load = (): Promise<ConsoleModule | null> => {
    const once = (loading ??= ports.load());

    void once.then((module) => {
      if (module === null && loading === once) loading = null;
    });
    return once;
  };
  const end = (screen: Screen): void => {
    screen.ended = true;
    screen.mounted?.dispose();

    if (kept === screen) kept = null;
  };

  ports.signal.addEventListener('abort', () => kept !== null && end(kept));

  /**
   * Opens a console for the session shown, by the page key, scope generation, session and launch (`id`), which the server ends a console for,
   * mounted once its script has loaded while it is in the page; one that left the page meanwhile ends, and shows again as another.
   */
  const open = (id: string, pageKey: string, sessionId: string, launch: string | null): Screen => {
    const host = document.createElement('div');
    const screen: Screen = { id, host, mounted: null, ended: false };

    host.className = 'console';
    host.dataset['console'] = id;
    host.append(emptyLine('Loading the console…'));
    void load().then((module) => {
      if (screen.ended) {
        return;
      }

      if (!host.isConnected) {
        end(screen);
        return;
      }

      if (module === null) {
        host.replaceChildren(emptyLine('The console could not be loaded. Reload the page to try again.'));
        return;
      }

      host.replaceChildren();
      screen.mounted = module.mount(host, {
        url: `/v1/conversation/console?pageKey=${encodeURIComponent(pageKey)}&sessionId=${encodeURIComponent(sessionId)}`,
        EventSource: ports.EventSource,
        type: async (data, size) => {
          const answer = await call(ports.post, CONSOLE_INPUT, { scopeGen: session.scope()?.scopeGen ?? -1, opId: ports.newOp(), sessionId, launch, data, ...size });

          return 'value' in answer ? null : String(answer.failed.body['error'] ?? `The keys were not sent to the session (status ${answer.failed.status}).`);
        },
        copy: (text) => void navigator.clipboard?.writeText(text).catch(() => undefined),
      });
    });
    return screen;
  };

  /**
   * One console's screen in its pane, by its id: the console a pool ticket covered when it is the same, else a new one; it ends with the screen
   * unless a pool ticket covers it then. A change of layout moves it as it is.
   */
  const Shown = ({ id, pageKey, sessionId, launch }: { id: string; pageKey: string; sessionId: string; launch: string | null }) => {
    const box = useRef<HTMLDivElement>(null);

    useLayoutEffect(() => {
      const screen = kept?.id === id ? kept : open(id, pageKey, sessionId, launch);

      if (kept !== null && kept !== screen) end(kept);
      kept = null;
      box.current!.append(screen.host);

      return () => {
        if (pool.shown() !== null && !screen.ended) {
          kept = screen;
        } else {
          end(screen);
        }
      };
    }, []);

    return h('div', { class: 'console-box', ref: box });
  };

  /** The Console tab's pane: the held session the page shows, current or earlier, or why it has none. */
  const Pane = () => {
    const current = session.session();
    const key = connection.key();
    const why = consoleNote(current);

    if (why !== null || current === null || key === null) {
      return h('p', { class: 'empty' }, why ?? 'Connecting to the server…');
    }

    const id = `${key} ${session.scope()?.scopeGen ?? ''} ${current.id} ${current.launch ?? ''}`;

    return h(Shown, { key: id, id, pageKey: key, sessionId: current.id, launch: current.launch });
  };

  const shows = (): boolean => hasConsole(session.session());
  const kind: TabKind = consoleKind({ shows, Pane, choose: () => tabs.choose(kind), fallback: () => fallback });

  return {
    kind,
    Covered: () => {
      const covered = pool.shown() !== null;

      // Once the pane drew, as a pool ticket stops covering it.
      useAfterDraw(() => {
        if (!covered && kept !== null && pool.shown() === null) end(kept);
      }, [covered]);
      return null;
    },
  };
}

/** The console script's and xterm.js styles' hashed names in the build this page was built with (`packages/web/assets.mjs`). */
declare const __CONSOLE_JS__: string;
declare const __XTERM_CSS__: string;

/**
 * Loads the console's script and xterm.js's styles, of the build this page was built with, from the server, the first time a console shows;
 * null when either cannot load, as after a server update.
 */
export function loadConsole(): Promise<ConsoleModule | null> {
  return new Promise((resolve) => {
    const styles = document.createElement('link');
    const script = document.createElement('script');
    let waiting = 2;
    let failed = false;
    const settle = (loaded: boolean) => {
      failed ||= !loaded;
      if (--waiting === 0) resolve(failed ? null : (globalThis as { switchboardConsole?: ConsoleModule }).switchboardConsole ?? null);
    };

    styles.rel = 'stylesheet';
    styles.href = `/page/${__XTERM_CSS__}`;
    styles.onload = () => settle(true);
    styles.onerror = () => settle(false);
    script.src = `/page/${__CONSOLE_JS__}`;
    script.onload = () => settle(true);
    script.onerror = () => settle(false);
    document.head.append(styles, script);
  });
}
