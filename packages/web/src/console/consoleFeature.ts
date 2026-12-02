// The Console feature (architecture.md § Web page, Console): its tab, and the one console it mounts for the shown session, which it moves between
// panes as the layout changes and ends once no pane shows it. The page composes it from the inputs below and reaches it only through what it
// returns.
import type { ScopeView, SessionView } from '@switchboard/protocol';
import { CONSOLE_INPUT } from '@switchboard/core/sessionInputRoutes';
import { call } from '../connection/call.js';
import type { Post } from '../connection/call.js';
import type { Answer } from '../connection/request.js';
import type { PageFeature } from '../shell/feature.js';
import { consoleNote, hasConsole } from '../tabs/render.js';
import type { TabKind } from '../tabs/tabs.js';
import type { ConsoleOptions, MountedConsole } from './console.js';
import { consoleKind } from './consoleTab.js';

/** What the console's script, `console.js`, offers once loaded (architecture.md § Web page). */
export interface ConsoleModule {
  mount(host: HTMLElement, options: ConsoleOptions): MountedConsole;
}

/** What the Console feature reads from the page and asks of it. */
export interface ConsoleInputs {
  /** Posts a page command (call.ts). */
  post: Post<Answer>;
  /** A new `opId` for a command. */
  newOp(): string;
  EventSource: new (url: string) => EventSource;
  /** Loads the console's script and styles (`loadConsole`); null when they cannot load. */
  load(): Promise<ConsoleModule | null>;
  /** Ends the console with the page. */
  signal: AbortSignal;
  /** The page key, null before the first `hello`, the page's scope and its session. */
  key(): string | null;
  scope(): ScopeView | null;
  session(): SessionView | null;
  /** Takes a pane from the tree the page drew in it, so the feature draws into it itself. */
  takePane(pane: HTMLElement): void;
  /** Chooses the kind's tab, as a press on it does. */
  choose(kind: TabKind): void;
  /** The kind the conversation's pane shows in place of a Console gone, while that kind has something to show. */
  fallback(): TabKind;
}

/** The Console feature as the page registers it (`PageFeature`), with its tab kind. */
export interface ConsoleFeature extends PageFeature {
  readonly kind: TabKind;
  /** After a draw: ends the console once no pane shows it. */
  drawn(): void;
}

/** A pane's one line, as `renderEmpty` draws it. */
function emptyLine(text: string): HTMLElement {
  const line = document.createElement('p');

  line.className = 'empty';
  line.textContent = text;
  return line;
}

export function consoleFeature(inputs: ConsoleInputs): ConsoleFeature {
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

  inputs.signal.addEventListener('abort', end);

  /**
   * Draws the Console tab: the selected conversation's held session, mounted once per page key, scope generation, session and launch, and
   * moved, not mounted again, when another pane shows it.
   */
  const draw = (pane: HTMLElement): void => {
    const session = inputs.session();
    const key = inputs.key();
    const why = consoleNote(session);

    if (why !== null || session === null || key === null) {
      inputs.takePane(pane);
      pane.replaceChildren(emptyLine(why ?? 'Connecting to Switchboard…'));
      return;
    }

    // The hub ends a console when the page's scope generation, session or launch changes, so the page mounts a new one then.
    const scope = inputs.scope();
    const id = `${key} ${scope?.scopeGen ?? ''} ${session.id} ${session.launch ?? ''}`;

    if (shown?.id === id) {
      if (shown.host.parentElement !== pane) {
        inputs.takePane(pane);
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
    inputs.takePane(pane);
    pane.replaceChildren(host);

    const sessionId = session.id;
    const launch = session.launch;

    loading ??= inputs.load();
    void loading.then((module) => {
      if (shown !== one) {
        return;
      }

      // A draw that took the host off the page, as a pool ticket's, may come without `drawn`; the console mounts when it shows again.
      if (host.parentElement === null) {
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
        url: `/v1/conversation/console?window=${encodeURIComponent(key)}&sessionId=${encodeURIComponent(sessionId)}`,
        EventSource: inputs.EventSource,
        type: async (data, size) => {
          const answer = await call(inputs.post, CONSOLE_INPUT, { scopeGen: inputs.scope()?.scopeGen ?? -1, opId: inputs.newOp(), sessionId, launch, data, ...size });

          return 'value' in answer ? null : String(answer.failed.body['error'] ?? `The keys were not sent to the session (status ${answer.failed.status}).`);
        },
        copy: (text) => void navigator.clipboard?.writeText(text).catch(() => undefined),
        readOnly: inputs.scope()?.earlier === true,
      });
    });
  };

  const shows = (): boolean => hasConsole(inputs.session());
  const kind: TabKind = consoleKind({ shows, draw, choose: () => inputs.choose(kind), fallback: () => inputs.fallback() });

  return {
    kind,
    drawn: () => {
      if (shown !== null && shown.host.parentElement === null) {
        end();
      }
    },
  };
}

/** The console script's and xterm.js styles' hashed names in the build this page was built with (`packages/web/assets.mjs`). */
declare const __CONSOLE_JS__: string | undefined;
declare const __XTERM_CSS__: string | undefined;

/**
 * Loads the console's script and xterm.js's styles, of the build this page was built with, from the hub, the first time a console shows;
 * null when either cannot load, as after a hub update.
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
    styles.href = `/page/${typeof __XTERM_CSS__ === 'string' ? __XTERM_CSS__ : 'xterm.css'}`;
    styles.onload = () => settle(true);
    styles.onerror = () => settle(false);
    script.src = `/page/${typeof __CONSOLE_JS__ === 'string' ? __CONSOLE_JS__ : 'console.js'}`;
    script.onload = () => settle(true);
    script.onerror = () => settle(false);
    document.head.append(styles, script);
  });
}
