// The context meter's menu (architecture.md § Context meter): closed, open, or asking to confirm Compact, which sends /compact as a chosen slash
// command to the session the page shows, leaving the box's draft alone; and the details, read once on Show details for the page's scope and
// session they were asked for, dropped when the menu closes or the page shows another scope. The `contextMenu` slice holds both; only this
// module writes it.
import type { ComponentProps, RefObject } from 'preact';
import { SEND } from '@switchboard/shared/routes/conversationRoutes';
import { CONTEXT_DETAILS } from '@switchboard/shared/routes/sessionRoutes';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import type { Store } from '../shell/store.js';
import type { ComposerServer } from './composerServer.js';
import type { ContextDetailsState, ContextMenuState, ContextMeter, ContextMeterActions } from './contextMeter.js';
import type { SessionSlice } from './sessionSlice.js';

/** What details were asked for: the page key, scope generation and session then. */
interface Asked {
  readonly key: string | null;
  readonly scopeGen: number | null;
  readonly sessionId: string;
}

export interface ContextMenu {
  readonly menu: ContextMenuState;
  readonly details: (Asked & { readonly state: ContextDetailsState }) | null;
}

const CLOSED: ContextMenu = { menu: 'closed', details: null };

/**
 * Adds the `contextMenu` slice to the store. It reads the scope and session shown, the page key and whether commands can go; `host` is the meter's
 * element, which holds its controls; `signal` ends its listener with the page.
 */
export function contextMenu(store: Store, server: Pick<ComposerServer, 'callRoute' | 'newOp'>, session: Pick<SessionSlice, 'scope' | 'session'>, connection: Pick<ConnectionSlice, 'connected' | 'key'>, host: RefObject<HTMLElement | null>, signal: AbortSignal) {
  const slice = store.own<'contextMenu', ContextMenu>('contextMenu', CLOSED);
  /** Whether the page shows what the details were asked for. */
  const shownFor = (asked: Asked): boolean => asked.key === connection.key() && asked.scopeGen === (session.scope()?.scopeGen ?? null) && asked.sessionId === session.session()?.id;
  /** Sets the menu, giving the focus to the control `focus` names (`data-context`); closed, it drops the details. */
  const set = (menu: ContextMenuState, focus: string | null = null): void => {
    slice.set(menu === 'closed' ? CLOSED : { ...slice.get(), menu });

    if (focus !== null) {
      host.current?.querySelector<HTMLElement>(`[data-context="${focus}"]`)?.focus();
    }
  };
  /** Sends /compact to the session shown; answers why it was refused, or null. */
  const compact = async (): Promise<string | null> => {
    const shown = session.session();

    set('closed', 'toggle');

    if (shown === null || shown.conversation !== 'full' || !connection.connected()) {
      return null;
    }

    const answer = await server.callRoute(SEND, { scopeGen: session.scope()?.scopeGen ?? -1, opId: server.newOp(), sessionId: shown.id, launch: shown.launch, text: '/compact', command: true });

    return 'failed' in answer ? String(answer.failed.body['error'] ?? 'The session did not run /compact.') : null;
  };
  const showDetails = async (): Promise<void> => {
    const shown = session.session();

    if (shown === null) {
      return;
    }

    const scopeGen = session.scope()?.scopeGen ?? null;
    const asked = { key: connection.key(), scopeGen, sessionId: shown.id, state: { state: 'loading' } as const };

    slice.set({ ...slice.get(), details: asked });

    const answer = await server.callRoute(CONTEXT_DETAILS, { scopeGen: scopeGen ?? -1, sessionId: shown.id });

    // The menu closed or was asked again meanwhile.
    if (slice.get().details !== asked) {
      return;
    }

    slice.set({
      ...slice.get(),
      details: { ...asked, state: 'value' in answer ? { state: 'shown', details: answer.value.details } : { state: 'failed', error: String(answer.failed.body['error'] ?? 'Switchboard could not read the details.') } },
    });
  };

  // A click in the meter can redraw the element it hit, which is still on the click's path.
  document.addEventListener(
    'click',
    (event) => {
      if (slice.get().menu !== 'closed' && (host.current === null || !event.composedPath().includes(host.current))) {
        set('closed');
      }
    },
    { signal },
  );

  return {
    subscribe: slice.subscribe,
    /**
     * The meter as the composer draws it, for the session shown, null with none; `compactable` is whether that session takes /compact, one the
     * composer can talk to, and `refused` says why its /compact was refused.
     */
    meter(compactable: boolean, refused: (error: string) => void): ComponentProps<typeof ContextMeter> | null {
      const shown = session.session();
      const { menu, details } = slice.get();
      const actions: ContextMeterActions = {
        toggle: () => set(slice.get().menu === 'closed' ? 'open' : 'closed'),
        compact: () => set('confirm', 'compact-confirm'),
        cancel: () => set('open', 'compact'),
        confirm: () => void compact().then((error) => error !== null && refused(error)),
        details: () => void showDetails(),
        escape: () => set('closed', 'toggle'),
      };

      return shown === null
        ? null
        : {
            view: shown.context,
            // Confirm asks only while the session still takes /compact.
            menu: !compactable && menu === 'confirm' ? 'open' : menu,
            compact: compactable,
            // Details asked for another scope or session, as before a reconnect or with another session shown, are not shown.
            details: details !== null && shownFor(details) ? details.state : { state: 'none' },
            actions,
          };
    },
    /** The page drew another state of the work item shown: a Confirm the session no longer takes /compact for (`compactable`) is the open menu again. */
    follow(compactable: boolean): void {
      if (!compactable && slice.get().menu === 'confirm') {
        slice.set({ ...slice.get(), menu: 'open' });
      }
    },
    /** Closes the menu, as when the page's window loses the focus. */
    close(): void {
      if (slice.get().menu !== 'closed') {
        set('closed');
      }
    },
    /** Another work item shows: the menu starts closed. */
    reset(): void {
      slice.set(CLOSED);
    },
  };
}

export type ContextMenuSlice = ReturnType<typeof contextMenu>;
