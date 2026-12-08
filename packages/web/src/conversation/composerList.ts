// The composer's `@` file list and `/` command list: what the text before the caret asks for, the option the arrow keys mark, and the option
// chosen into the box. The `composerList` slice holds the list shown; only this module writes it.
import { COMMANDS } from '@switchboard/shared/routes/sessionRoutes';
import { PICKER_FILES } from '@switchboard/shared/routes/sessionInputRoutes';
import { read } from '../connection/call.js';
import type { ConnectionSlice } from '../connection/connectionSlice.js';
import type { SelectionSlice } from '../shell/selection.js';
import type { Store } from '../shell/store.js';
import type { ComposerMenu } from './composer.js';
import { commandQuery, mentionOf, mentionQuery } from './composerInput.js';
import type { ComposerInput } from './composerInput.js';
import type { ComposerServer } from './composerServer.js';
import type { SessionSlice } from './sessionSlice.js';

/** The list shown: its options, where a file list's `@` query starts in the box, and the option the arrow keys mark. */
export interface ComposerList {
  readonly list: ComposerMenu;
  readonly start: number | null;
  readonly active: number;
}

/** An option put in the box: the box's text then, and whether the caret goes to its end, as after a command; a file's mention leaves it after the mention. */
export interface Chosen {
  readonly text: string;
  readonly end: boolean;
}

/**
 * Adds the `composerList` slice to the store. It reads the scope and session asked about and the page key; `selection` the page's choice of a work
 * item or session, so an answer asked for an earlier one is left; `editing` the box's edits, which drop a list asked for before them.
 */
export function composerList(store: Store, server: Pick<ComposerServer, 'requests' | 'callRoute'>, session: Pick<SessionSlice, 'scope' | 'session'>, connection: Pick<ConnectionSlice, 'key'>, selection: Pick<SelectionSlice, 'choice' | 'latest'>, editing: ComposerInput) {
  const slice = store.own<'composerList', ComposerList | null>('composerList', null);

  // Closing the list drops its request still on the way, so its answer does not open it again.
  const close = (): void => {
    editing.cancel();
    slice.set(null);
  };
  /**
   * The list's option for the box: a file's mention put in place of the `@` query, or a slash command chosen as the box's text. The caller puts
   * the text in the box and then closes the list.
   */
  const choose = (index: number, element: HTMLTextAreaElement): Chosen | null => {
    const open = slice.get();

    if (open === null || open.list.items[index] === undefined) {
      return null;
    }

    let chosen: Chosen;

    if (open.list.kind === 'files') {
      const mention = mentionOf(open.list.items[index].path);

      if (mention !== null) {
        element.setRangeText(`${mention} `, open.start!, element.selectionEnd, 'end');
        editing.changed(element.value);
      }

      chosen = { text: element.value, end: false };
    } else {
      chosen = { text: editing.choose(open.list.items[index].name), end: true };
    }

    return chosen;
  };
  /** Closes the list, or drops one asked for but not shown yet; says whether one showed. */
  const dismiss = (): boolean => {
    const showed = slice.get() !== null;

    close();
    return showed;
  };

  return {
    /** The list as the composer draws it, or null when it is closed. */
    shown: (): ComposerList | null => slice.get(),
    subscribe: slice.subscribe,
    /** The `@` picker and the `/` list follow the box's text before the caret; New session in this work item…'s draft (`drafting`) has no session to list commands. */
    async follow(text: string, caret: number, drafting: boolean): Promise<void> {
      const before = text.slice(0, caret);
      const mention = mentionQuery(before);
      const slash = commandQuery(before);
      const ask = editing.ask();
      const scopeGen = session.scope()?.scopeGen;
      const shown = session.session();
      const key = connection.key();
      // A later choice of a work item or session leaves the answer for the earlier one.
      const picked = selection.choice();
      const current = (): boolean => editing.current(ask) && scopeGen === session.scope()?.scopeGen && selection.latest(picked);

      if (mention !== null && key !== null) {
        const answer = await read(server.requests, PICKER_FILES, key, { q: mention.query });

        if (current()) {
          slice.set({ list: { kind: 'files', items: 'value' in answer ? answer.value.files : [] }, start: mention.start, active: 0 });
        }
      } else if (slash !== null && shown !== null && !drafting) {
        const answer = await server.callRoute(COMMANDS, { scopeGen: scopeGen ?? -1, sessionId: shown.id });
        const commands = ('value' in answer ? answer.value.commands : []).filter((one) => one.name.toLowerCase().includes(slash.toLowerCase()));

        if (current()) {
          slice.set({ list: { kind: 'commands', items: commands.sort((a, b) => Number(!a.name.toLowerCase().startsWith(slash.toLowerCase())) - Number(!b.name.toLowerCase().startsWith(slash.toLowerCase()))) }, start: null, active: 0 });
        }
      } else {
        // The box drew its text already; only a list asked for is dropped.
        close();
      }
    },
    choose,
    /**
     * Moves the marked option, chooses it or closes the list on its keys: false when the key was not the list's, the option put in the box when it
     * chose one, else true.
     */
    key(event: KeyboardEvent, element: HTMLTextAreaElement): boolean | Chosen {
      const open = slice.get();

      if (open !== null && open.list.items.length > 0 && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        slice.set({ ...open, active: (open.active + (event.key === 'ArrowDown' ? 1 : open.list.items.length - 1)) % open.list.items.length });
        event.preventDefault();
        return true;
      }

      // Only a bare Enter or Tab picks: Shift+Enter adds a line and Shift+Tab moves the focus, and with Ctrl, Alt or Meta the key does nothing,
      // so a half-typed query is never sent.
      if (open !== null && (event.key === 'Enter' || event.key === 'Tab') && open.list.items.length > 0 && !event.shiftKey) {
        event.preventDefault();
        return (!event.ctrlKey && !event.altKey && !event.metaKey ? choose(open.active, element) : null) ?? true;
      }

      // An Escape the box uses is marked used, so the page's own Escape does not also close the drawer or the maximized column.
      if (event.key === 'Escape') {
        if (dismiss()) {
          event.preventDefault();
        }

        return true;
      }

      return false;
    },
    close,
    dismiss,
  };
}

export type ComposerListSlice = ReturnType<typeof composerList>;
