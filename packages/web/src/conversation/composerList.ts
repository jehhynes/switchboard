// The composer's `@` file list and `/` command list: what the text before the caret asks for, the option the arrow keys mark, and the option
// chosen into the box.
import type { RefObject } from 'preact';
import { COMMANDS } from '@switchboard/protocol/sessionRoutes';
import { PICKER_FILES } from '@switchboard/core/sessionInputRoutes';
import type { Route as Declared } from '@switchboard/core/route';
import { read } from '../connection/call.js';
import type { Called } from '../connection/call.js';
import type { Answer, RequestDeps } from '../connection/request.js';
import type { PageState } from '../shell/pageState.js';
import type { SelectionSlice } from '../shell/selection.js';
import type { ComposerMenu } from './composer.js';
import { commandQuery, mentionOf, mentionQuery } from './composerInput.js';
import type { ComposerInput } from './composerInput.js';

export interface ComposerListInputs {
  page(): Pick<PageState, 'key' | 'scope' | 'session'>;
  /** The page's choice of work item or session, so an answer asked for an earlier one is left. */
  selection: Pick<SelectionSlice, 'choice' | 'latest'>;
  requests: RequestDeps;
  /** Calls a declared route (call.ts) with the page key. */
  callRoute<I extends Record<string, unknown>, O>(route: Declared<I, O>, input: NoInfer<I>): Promise<Called<O, Answer>>;
  /** The box's edits, which drop a list asked for before them. */
  editing: ComposerInput;
  box: RefObject<HTMLTextAreaElement | null>;
  text(): string;
  /** The box takes this text, drawn at once. */
  put(text: string): void;
  /** An option went into the box: the composer draws and keeps its draft. */
  chosen(): void;
  /** Whether New session in this work item…'s draft shows, which has no session to list commands. */
  drafting(): boolean;
  draw(): void;
}

export function composerList(inputs: ComposerListInputs) {
  const { editing, box } = inputs;
  let menu: (ComposerMenu & { start?: number }) | null = null;
  let active = 0;

  // Closing the list drops its request still on the way, so its answer does not open it again.
  const close = (): void => {
    editing.cancel();
    menu = null;
  };
  /** Closes the list, or drops one asked for but not shown yet; says whether one showed. */
  const dismiss = (): boolean => {
    editing.cancel();

    if (menu === null) {
      return false;
    }

    close();
    inputs.draw();
    return true;
  };
  /** Puts the list's option in the box: a file's mention in place of the `@` query, or a slash command chosen as the box's text. */
  const choose = (index: number): void => {
    const open = menu;
    const element = box.current!;

    if (open === null || open.items[index] === undefined) {
      return;
    }

    if (open.kind === 'files') {
      const mention = mentionOf(open.items[index].path);

      if (mention !== null) {
        element.setRangeText(`${mention} `, open.start!, element.selectionEnd, 'end');
        editing.changed(element.value);
        inputs.put(element.value);
      }
    } else {
      inputs.put(editing.choose(open.items[index].name));
      element.setSelectionRange(element.value.length, element.value.length);
    }

    close();
    element.focus();
    inputs.chosen();
  };

  return {
    /** The list as the composer draws it, or null when it is closed. */
    shown: (): { list: ComposerMenu; active: number } | null => (menu === null ? null : { list: menu, active }),
    /** The `@` picker and the `/` list follow the text before the caret. */
    async follow(): Promise<void> {
      const state = inputs.page();
      const text = inputs.text();
      const before = text.slice(0, box.current?.selectionStart ?? text.length);
      const mention = mentionQuery(before);
      const slash = commandQuery(before);
      const ask = editing.ask();
      const scopeGen = state.scope?.scopeGen;
      // A later choice of a work item or session leaves the answer for the earlier one.
      const picked = inputs.selection.choice();
      const current = (): boolean => editing.current(ask) && scopeGen === inputs.page().scope?.scopeGen && inputs.selection.latest(picked);

      if (mention !== null && state.key !== null) {
        const answer = await read(inputs.requests, PICKER_FILES, state.key, { q: mention.query });

        if (current()) {
          menu = { kind: 'files', start: mention.start, items: 'value' in answer ? answer.value.files : [] };
          active = 0;
          inputs.draw();
        }
      } else if (slash !== null && state.session !== null && !inputs.drafting()) {
        const answer = await inputs.callRoute(COMMANDS, { scopeGen: state.scope?.scopeGen ?? -1, sessionId: state.session.id });
        const commands = ('value' in answer ? answer.value.commands : []).filter((one) => one.name.toLowerCase().includes(slash.toLowerCase()));

        if (current()) {
          menu = { kind: 'commands', items: commands.sort((a, b) => Number(!a.name.toLowerCase().startsWith(slash.toLowerCase())) - Number(!b.name.toLowerCase().startsWith(slash.toLowerCase()))) };
          active = 0;
          inputs.draw();
        }
      } else if (menu !== null) {
        close();
        inputs.draw();
      } else {
        // The box drew its text already; only a list asked for is dropped.
        editing.cancel();
      }
    },
    choose,
    /** Moves the marked option, chooses it or closes the list on its keys; says whether the key was the list's. */
    key(event: KeyboardEvent): boolean {
      if (menu !== null && menu.items.length > 0 && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
        active = (active + (event.key === 'ArrowDown' ? 1 : menu.items.length - 1)) % menu.items.length;
        inputs.draw();
        event.preventDefault();
        return true;
      }

      // Only a bare Enter or Tab picks: Shift+Enter adds a line and Shift+Tab moves the focus, and with Ctrl, Alt or Meta the key does nothing,
      // so a half-typed query is never sent.
      if (menu !== null && (event.key === 'Enter' || event.key === 'Tab') && menu.items.length > 0 && !event.shiftKey) {
        if (!event.ctrlKey && !event.altKey && !event.metaKey) {
          choose(active);
        }

        event.preventDefault();
        return true;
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
