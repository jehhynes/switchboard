// The context meter's menu (architecture.md § Context meter): closed, open, or asking to confirm Compact, which sends /compact as a chosen slash
// command to the session the page shows, leaving the box's draft alone; and the details, read once on Show details for the page's scope and
// session they were asked for, dropped when the menu closes or the page shows another scope.
import type { ComponentProps } from 'preact';
import type { Route as Declared } from '@switchboard/core/route';
import { CONTEXT_DETAILS, SEND } from '@switchboard/protocol/sessionRoutes';
import type { Called } from '../connection/call.js';
import type { Answer } from '../connection/request.js';
import type { PageState } from '../shell/pageState.js';
import type { ContextDetailsState, ContextMenuState, ContextMeter, ContextMeterActions } from './contextMeter.js';

export interface ContextMenuInputs {
  page(): Pick<PageState, 'connected' | 'key' | 'scope' | 'session'>;
  /** Whether the session shown takes /compact: one the composer can talk to. */
  compactable(): boolean;
  /** Calls a declared route (call.ts) with the page key. */
  callRoute<I extends Record<string, unknown>, O>(route: Declared<I, O>, input: NoInfer<I>): Promise<Called<O, Answer>>;
  newOp(): string;
  /** The work item the composer shows, or null. */
  shown(): number | null;
  /** Says why a work item's /compact was refused, above its box now or when it shows again. */
  refused(workItemId: number | null, error: string): void;
  /** The meter's host, which holds its controls. */
  host(): HTMLElement | null;
  /** Draws the composer, which holds the meter. */
  draw(): void;
  signal: AbortSignal;
}

type Asked = { key: string | null; scopeGen: number | null; sessionId: string };

export function contextMenu(inputs: ContextMenuInputs) {
  const { page } = inputs;
  let menu: ContextMenuState = 'closed';
  let details: (Asked & { state: ContextDetailsState }) | null = null;

  const shownFor = (asked: Asked): boolean => {
    const state = page();

    return asked.key === state.key && asked.scopeGen === (state.scope?.scopeGen ?? null) && asked.sessionId === state.session?.id;
  };
  /** Sets the menu and draws it, giving the focus to the control `focus` names (`data-context`). */
  const set = (next: ContextMenuState, focus: string | null = null): void => {
    menu = next;

    if (next === 'closed') {
      details = null;
    }

    inputs.draw();

    if (focus !== null) {
      inputs.host()?.querySelector<HTMLElement>(`[data-context="${focus}"]`)?.focus();
    }
  };
  const compact = async (): Promise<void> => {
    const state = page();
    const session = state.session;

    set('closed', 'toggle');

    if (session === null || session.conversation !== 'full' || !state.connected) {
      return;
    }

    const from = inputs.shown();
    const answer = await inputs.callRoute(SEND, { scopeGen: state.scope?.scopeGen ?? -1, opId: inputs.newOp(), sessionId: session.id, launch: session.launch, text: '/compact', command: true });

    if ('failed' in answer) {
      inputs.refused(from, String(answer.failed.body['error'] ?? 'The session did not run /compact.'));
    }
  };
  const showDetails = async (): Promise<void> => {
    const state = page();
    const session = state.session;

    if (session === null) {
      return;
    }

    const asked = { key: state.key, scopeGen: state.scope?.scopeGen ?? null, sessionId: session.id, state: { state: 'loading' } as ContextDetailsState };

    details = asked;
    inputs.draw();

    const answer = await inputs.callRoute(CONTEXT_DETAILS, { scopeGen: state.scope?.scopeGen ?? -1, sessionId: session.id });

    // The menu closed, was asked again, or the page moved to another scope meanwhile.
    if (details !== asked || !shownFor(asked)) {
      return;
    }

    details = {
      ...asked,
      state: 'value' in answer ? { state: 'shown', details: answer.value.details } : { state: 'failed', error: String(answer.failed.body['error'] ?? 'Switchboard could not read the details.') },
    };
    inputs.draw();
  };
  const actions: ContextMeterActions = {
    toggle: () => set(menu === 'closed' ? 'open' : 'closed'),
    compact: () => set('confirm', 'compact-confirm'),
    cancel: () => set('open', 'compact'),
    confirm: () => void compact(),
    details: () => void showDetails(),
    escape: () => set('closed', 'toggle'),
  };

  // A click in the meter can redraw the element it hit, which is still on the click's path.
  document.addEventListener(
    'click',
    (event) => {
      const host = inputs.host();

      if (menu !== 'closed' && (host === null || !event.composedPath().includes(host))) {
        set('closed');
      }
    },
    { signal: inputs.signal },
  );

  return {
    /** The meter as the composer draws it, for the session shown; null with none. */
    meter(): ComponentProps<typeof ContextMeter> | null {
      const session = page().session;
      const compact = inputs.compactable();

      if (!compact && menu === 'confirm') {
        menu = 'open';
      }

      if (details !== null && !shownFor(details)) {
        details = null;
      }

      return session === null ? null : { view: session.context, menu, compact, details: details?.state ?? { state: 'none' }, actions };
    },
    /** Closes the menu, as when the page's window loses the focus. */
    close(): void {
      if (menu !== 'closed') {
        set('closed');
      }
    },
    /** Another work item shows: the menu starts closed, without drawing. */
    reset(): void {
      menu = 'closed';
      details = null;
    },
  };
}
