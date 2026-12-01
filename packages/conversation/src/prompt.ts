import { createHash } from 'node:crypto';
import headless from '@xterm/headless';
import { menuCursor } from './input.js';

/**
 * A prompt Claude Code shows in its terminal and waits on, as the web page shows it (architecture.md § Web page): a permission prompt, an
 * AskUserQuestion form or a start prompt such as folder trust, read from the visible screen in the classic renderer (mechanics M70, M102).
 */
export interface ScreenPrompt {
  /** A hash of the prompt's lines, which a key names, so a key goes only to the prompt the operator saw. */
  id: string;
  /** The prompt as the terminal draws it, from below the rule above it to the screen's last line, trailing blank lines left out. */
  lines: string[];
  /**
   * Its options, each answered by its digit; "Type something", which needs typing, is left out. A start prompt's options are unnumbered, so
   * their keys are their positions, answered by moving the cursor and Enter (`promptInput`).
   */
  options: Array<{ key: string; label: string; selected: boolean }>;
  /** A question form's tab strip ("← ☐ Color ✔ Submit →") is shown, so → moves to the next question or to Submit. */
  next: boolean;
}

/** A key the page may send to a prompt: an option's digit, Escape, or → on a question form. */
export type PromptKey = `${number}` | 'escape' | 'next';

const RULE = /^\s*[─━]{10,}/;
const OPTION = /^\s*(❯\s*)?(\d)\.\s+(.*?)\s*$/;
/** An option as Claude Code draws it without `TERM`, its cursor ">" (mechanics M121), read only on a screen `menuCursor` takes for a menu. */
const ASCII_OPTION = /^\s*([❯>]\s*)?(\d)\.\s+(.*?)\s*$/;
const TABS = /^\s*←.*→\s*$/;

/** An unnumbered option under the cursor, as a start prompt draws it: indent, cursor, the label (mechanics M70). */
const CURSOR = /^(\s*)[❯>](\s+)(\S.*?)\s*$/;

/**
 * Reads the prompt on the visible screen's rows, or null when none is shown: no numbered option 1, or none with the cursor and no "Esc to
 * cancel" or "Enter to …" line; and no start prompt either.
 */
export function readPrompt(rows: readonly string[]): ScreenPrompt | null {
  return readMenu(rows)?.prompt ?? null;
}

/**
 * How a key the prompt offers answers the prompt on the screen's rows: the `keys` to write, an option's digit, Escape or →, or for an unnumbered
 * option the arrows that move the cursor to it; `confirm` says Enter must follow once the screen shows the cursor there.
 */
export function promptInput(rows: readonly string[], key: PromptKey): { keys: string[]; confirm: boolean } {
  const menu = readMenu(rows);

  if (menu === null || menu.numbered || key === 'escape' || key === 'next') {
    return { keys: [promptKeyData(key)], confirm: false };
  }

  const from = menu.prompt.options.findIndex((option) => option.selected);
  const to = menu.prompt.options.findIndex((option) => option.key === key);

  return { keys: Array<string>(Math.abs(to - from)).fill(to > from ? '\u001b[B' : '\u001b[A'), confirm: true };
}

/** Whether two reads show the same prompt, wherever its cursor is. */
export function samePrompt(one: ScreenPrompt, other: ScreenPrompt): boolean {
  const uncursored = (prompt: ScreenPrompt) => JSON.stringify([prompt.lines.map((line) => line.replace(/^(\s*)[❯>](?=\s)/, '$1 ')), prompt.options.map((option) => [option.key, option.label]), prompt.next]);

  return uncursored(one) === uncursored(other);
}

function readMenu(rows: readonly string[]): { prompt: ScreenPrompt; numbered: boolean } | null {
  const lines = [...rows];

  while (lines.length > 0 && lines.at(-1)!.trim() === '') {
    lines.pop();
  }

  const startPrompt = readStartPrompt(lines);

  if (startPrompt !== null) {
    return startPrompt;
  }

  let first = -1;
  const option = menuCursor(lines) ? ASCII_OPTION : OPTION;

  for (let index = lines.length - 1; index >= 0 && first === -1; index--) {
    first = option.exec(lines[index]!)?.[2] === '1' ? index : -1;
  }

  // A menu has the cursor on one of its options, or says how to answer it, as the input guard reads a menu (screenState.menu).
  if (first === -1 || !(menuCursor(lines.slice(first)) || lines.slice(first).some((line) => /Esc to (cancel|exit|go back)|Enter to (confirm|select)/i.test(line)))) {
    return null;
  }

  let start = first;

  while (start > 0 && !RULE.test(lines[start - 1]!)) {
    start--;
  }

  const shown = lines.slice(start).map((line) => line.trimEnd());
  const options: ScreenPrompt['options'] = [];
  let expected = 1;

  for (const line of lines.slice(first)) {
    const match = option.exec(line);

    if (match === null || Number(match[2]) !== expected) {
      continue;
    }

    expected++;

    if (!/^(\[.\]\s*)?Type something\.?$/i.test(match[3]!)) {
      options.push({ key: match[2]!, label: match[3]!, selected: match[1] !== undefined });
    }
  }

  return { prompt: { id: promptId(shown), lines: shown, options, next: shown.some((line) => TABS.test(line)) }, numbered: true };
}

/**
 * A start prompt, such as folder trust (mechanics M70): the cursor's line and the lines beside it indented to its label, one option each,
 * above an "Enter to confirm" line.
 */
function readStartPrompt(lines: readonly string[]): { prompt: ScreenPrompt; numbered: boolean } | null {
  let confirm = lines.length - 1;

  while (confirm >= 0 && !/Enter to confirm/.test(lines[confirm]!)) {
    confirm--;
  }

  let cursor = -1;

  for (let index = confirm - 1; index >= 0 && cursor === -1; index--) {
    cursor = CURSOR.test(lines[index]!) ? index : -1;
  }

  const [, indent, gap, label] = cursor === -1 ? [] : CURSOR.exec(lines[cursor]!)!;

  // A numbered menu is read by its numbers, even with a numbered list in the text above it.
  if (cursor === -1 || /^\d\.\s/.test(label!)) {
    return null;
  }

  const sibling = new RegExp(`^ {${indent!.length + 1 + gap!.length}}(\\S.*?)\\s*$`);
  let top = cursor;
  let bottom = cursor;

  while (top > 0 && sibling.test(lines[top - 1]!)) {
    top--;
  }

  while (bottom + 1 < confirm && sibling.test(lines[bottom + 1]!)) {
    bottom++;
  }

  if (top === bottom) {
    return null;
  }

  let start = top;

  while (start > 0 && !RULE.test(lines[start - 1]!)) {
    start--;
  }

  const shown = lines.slice(start).map((line) => line.trimEnd());
  const options = lines.slice(top, bottom + 1).map((line, index) => ({
    key: String(index + 1),
    label: (top + index === cursor ? label : sibling.exec(line)![1])!,
    selected: top + index === cursor,
  }));

  return { prompt: { id: promptId(shown), lines: shown, options, next: false }, numbered: false };
}

function promptId(lines: readonly string[]): string {
  return createHash('sha256').update(lines.join('\n')).digest('hex').slice(0, 16);
}

/** The visible screen's rows of a holder snapshot, as plain text. */
export async function screenRows(snapshot: { data: string; cols: number; rows: number }): Promise<string[]> {
  const term = new headless.Terminal({ cols: snapshot.cols, rows: snapshot.rows, scrollback: snapshot.rows, allowProposedApi: true });

  try {
    await new Promise<void>((resolve) => term.write(snapshot.data, resolve));

    const buffer = term.buffer.active;
    const rows: string[] = [];

    for (let row = buffer.baseY; row < buffer.baseY + snapshot.rows; row++) {
      rows.push((buffer.getLine(row) as unknown as { translateToString(trim: boolean): string } | undefined)?.translateToString(true) ?? '');
    }

    return rows;
  } finally {
    term.dispose();
  }
}

/** The bytes a prompt key writes: the digit, Escape, or the right arrow. */
export function promptKeyData(key: PromptKey): string {
  return key === 'escape' ? '\u001b' : key === 'next' ? '\u001b[C' : key;
}
