// The composer box's input state besides its text: the slash command chosen from the list
// and the `@` or `/` list's request still on its way. Every change of the box's text goes through it.

/** Whether `text` is one line that is `chosen` alone or followed by a space, so it still names the command chosen from the list. */
function startsWith(text: string, chosen: string): boolean {
  return !text.trim().includes('\n') && (text.trim() === chosen || text.startsWith(`${chosen} `));
}

export interface ComposerInput {
  /** The `/name` chosen from the list while the text still starts with it, else null. */
  readonly chosen: string | null;
  /** A change of the text other than a choice: keeps the chosen command only while the text starts with it, and drops the list's request. */
  changed(text: string): void;
  /** Another work item, or New session in this work item…: nothing chosen, no request. */
  reset(): void;
  /** Chooses `/name` from the list, returning the box's new text. */
  choose(name: string): string;
  /** Whether `text` goes as the chosen slash command, with `command: true`. */
  asCommand(text: string): boolean;
  /** Starts a request for the list, returning its token. */
  ask(): number;
  /** Whether the request `token` is the latest and was not dropped since. */
  current(token: number): boolean;
  /** Drops the request on its way, so its answer opens no list. */
  cancel(): void;
}

export function composerInput(): ComposerInput {
  let chosen: string | null = null;
  let asked = 0;

  return {
    get chosen() {
      return chosen;
    },
    changed(text) {
      if (chosen !== null && !startsWith(text, chosen)) {
        chosen = null;
      }

      asked++;
    },
    reset() {
      chosen = null;
      asked++;
    },
    choose(name) {
      chosen = `/${name}`;
      asked++;

      return `${chosen} `;
    },
    asCommand(text) {
      return chosen !== null && startsWith(text, chosen);
    },
    ask() {
      return ++asked;
    },
    current(token) {
      return token === asked;
    },
    cancel() {
      asked++;
    },
  };
}

/** The mention of a path as Claude Code writes it: `@path`, or `@"path"` for one with a space or a colon or an odd end; null for one with a quote. */
export function mentionOf(path: string): string | null {
  if (path === '' || /["\r\n]/.test(path)) {
    return null;
  }

  return !/[\s:]/.test(path) && /\w$/.test(path.replace(/\/+$/, '')) ? `@${path}` : `@"${path}"`;
}

/** The `@` query that ends the text before the caret, with where it starts; null for none. */
export function mentionQuery(before: string): { start: number; query: string } | null {
  const match = /(^|\s)@("[^"\n]*|[^\s"]*)$/.exec(before);

  return match === null ? null : { start: match.index + match[1]!.length, query: match[2]!.replace(/^"/, '') };
}

/** The command query when the text before the caret is a slash and one word; null otherwise. */
export function commandQuery(before: string): string | null {
  return /^\/([^\s/]*)$/.exec(before)?.[1] ?? null;
}
