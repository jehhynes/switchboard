// The Console feature (architecture.md § Web page, Console): its tab, and the one console it mounts for the shown session, which it moves between
// panes as the layout changes and ends once no pane shows it. The page reaches it only through what it returns.
import { CONSOLE_INPUT } from '@switchboard/core/sessionInputRoutes';
import { call } from '../connection/call.js';
import type { Post } from '../connection/call.js';
import type { Answer } from '../connection/request.js';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import type { SessionSlice } from '../conversation/sessionSlice.js';
import type { PageMoments } from '../shell/moments.js';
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
  /** Ends the console with the page. */
  signal: AbortSignal;
}

/** What the page's draw gives the Console until its pane is a component of the page's tree. */
export interface ConsolePanes {
  /** Takes a pane from the tree the page drew in it, so the feature draws into it itself. */
  takePane(pane: HTMLElement): void;
  /** The end of each draw of the shown work item's panes, after which a console no pane shows ends. */
  panesDrawn: PageMoments['panesDrawn'];
}

/** The Console feature as the page composes it: its tab kind. */
export interface ConsoleFeature {
  readonly kind: TabKind;
}

/** A pane's one line, as `renderEmpty` draws it. */
function emptyLine(text: string): HTMLElement {
  const line = document.createElement('p');

  line.className = 'empty';
  line.textContent = text;
  return line;
}

/**
 * Builds the Console feature from its ports, the page key (connection slice), the scope and session shown (session slice), the tab choice, the
 * kind the conversation's pane shows in place of a Console gone while that kind has something to show, and what the page's draw gives it.
 */
export function consoleFeature(
  ports: ConsolePorts,
  connection: Pick<ConnectionSlice, 'key'>,
  session: Pick<SessionSlice, 'scope' | 'session'>,
  tabs: Pick<TabCommands, 'choose'>,
  fallback: TabKind,
  panes: ConsolePanes,
): ConsoleFeature {
  /**
   * The console shown: its host, which is in a pane while one shows it, the ID of the stream it shows, and what is mounted in it once the
   * console's script has loaded.
   */
  let shown: { id: string; host: HTMLElement; mounted: MountedConsole | null } | null = null;
  let loading: Promise<ConsoleModule | null> | null = null;

  const end = (): void => {
    shown?.mounted?.dispose();
    shown = null;
  };

  ports.signal.addEventListener('abort', end);

  /**
   * Draws the Console tab: the held session the page shows, current or earlier, mounted once per page key, scope generation, session and launch, and
   * moved, not mounted again, when another pane shows it.
   */
  const draw = (pane: HTMLElement): void => {
    const current = session.session();
    const key = connection.key();
    const why = consoleNote(current);

    if (why !== null || current === null || key === null) {
      panes.takePane(pane);
      pane.replaceChildren(emptyLine(why ?? 'Connecting to the server…'));
      return;
    }

    // The server ends a console when the page's scope generation, session or launch changes, so the page mounts a new one then.
    const scope = session.scope();
    const id = `${key} ${scope?.scopeGen ?? ''} ${current.id} ${current.launch ?? ''}`;

    if (shown?.id === id) {
      if (shown.host.parentElement !== pane) {
        panes.takePane(pane);
        pane.replaceChildren(shown.host);
      }

      return;
    }

    end();

    const host = document.createElement('div');
    const one: NonNullable<typeof shown> = { id, host, mounted: null };

    shown = one;
    host.className = 'console';
    host.dataset['console'] = id;
    host.append(emptyLine('Loading the console…'));
    panes.takePane(pane);
    pane.replaceChildren(host);

    const sessionId = current.id;
    const launch = current.launch;

    loading ??= ports.load();
    void loading.then((module) => {
      if (shown !== one) {
        return;
      }

      // A draw that took the host off the page, as a pool ticket's, may come without `panesDrawn`; the console mounts when it shows again.
      if (!host.isConnected) {
        shown = null;
        return;
      }

      if (module === null) {
        host.replaceChildren(emptyLine('The console could not be loaded. Reload the page to try again.'));
        loading = null;
        return;
      }

      host.replaceChildren();
      one.mounted = module.mount(host, {
        url: `/v1/conversation/console?pageKey=${encodeURIComponent(key)}&sessionId=${encodeURIComponent(sessionId)}`,
        EventSource: ports.EventSource,
        type: async (data, size) => {
          const answer = await call(ports.post, CONSOLE_INPUT, { scopeGen: session.scope()?.scopeGen ?? -1, opId: ports.newOp(), sessionId, launch, data, ...size });

          return 'value' in answer ? null : String(answer.failed.body['error'] ?? `The keys were not sent to the session (status ${answer.failed.status}).`);
        },
        copy: (text) => void navigator.clipboard?.writeText(text).catch(() => undefined),
      });
    });
  };

  const shows = (): boolean => hasConsole(session.session());
  const kind: TabKind = consoleKind({ shows, draw, choose: () => tabs.choose(kind), fallback: () => fallback });

  // After a draw of the panes: the console ends once no pane shows it.
  panes.panesDrawn.subscribe(() => {
    if (shown !== null && !shown.host.isConnected) {
      end();
    }
  });

  return { kind };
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
