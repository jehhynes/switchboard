import { splitRewrite } from '@switchboard/shared/conversation/replyTags';

/**
 * An ordered list item's number at the start of its line. Claude Code numbers a list nested in another "a.", "b.", … and one nested deeper "i.",
 * "ii.", …, whatever the Markdown's numbers (mechanics M171), so no list number counts toward a key.
 */
const LIST_NUMBER = /^[ \t]*\d{1,9}[.)](?=[ \t])|^[ \t]+(?:[a-z]{1,2}|[ivxlcdm]{1,8})[.)](?=[ \t])/gm;

/**
 * The text without its code fences' lines, which the screen does not draw, so a fence's language does not count (mechanics M175). A line inside
 * code that looks like a fence is code and stays.
 */
function withoutFences(text: string): string {
  let fence: string | null = null;

  return text
    .split('\n')
    .filter((line) => {
      const open = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);

      if (open === null) {
        return true;
      }

      if (fence === null) {
        // A backtick fence's language holds no backtick.
        if (open[1]![0] === '`' && open[2]!.includes('`')) {
          return true;
        }

        fence = open[1]!;
        return false;
      }

      if (open[1]![0] === fence[0] && open[1]!.length >= fence.length && open[2]!.trim() === '') {
        fence = null;
        return false;
      }

      return true;
    })
    .join('\n');
}

/**
 * Letters and digits only, by which a screen copy and a transcript copy of one reply compare: the screen shows Markdown rendered, with no
 * backticks or asterisks, links as their text and nested list numbers as letters, the transcript raw.
 */
export const squash = (text: string): string =>
  withoutFences(text)
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(LIST_NUMBER, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    // The screen draws a bare "www." link with the scheme its target gets.
    .replace(/\bhttps?:\/\/(?=www\.)/gi, '')
    .replace(/[^\p{L}\p{N}]+/gu, '');

const LINK = /\[([^\]]*)\]\(\s*<?([^)\s>]*)>?(?:\s+"([^"]*)")?\s*\)/g;

/**
 * Markdown links as Claude Code draws them in a terminal without hyperlinks (2.1.330): "text (target)", or the target alone when it is the text,
 * and a title after as ("title"). Code spans are left as they are, since the screen shows them as written.
 */
export function drawnLinks(text: string): string {
  const draw = (part: string): string =>
    part.replace(LINK, (_whole, label: string, href: string, title: string | undefined) => {
      const mail = /^mailto:/i.test(href);
      const target = mail ? href.replace(/^mailto:/i, '') : href;
      const shown = label === '' || label === target ? target : `${label} (${target})`;

      return title === undefined ? shown : `${shown} ("${title}")`;
    });
  let out = '';
  let from = 0;

  // A code span closes at the next run of as many backticks as opened it.
  for (const span of text.matchAll(/(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g)) {
    out += draw(text.slice(from, span.index)) + span[0];
    from = span.index + span[0].length;
  }

  return out + draw(text.slice(from));
}

/** A reply with no letters or digits, such as "👍", is keyed by its text without comments, spaces or ASCII punctuation instead. */
const bareOf = (text: string): string => text.replace(/<!--[\s\S]*?-->/g, '').replace(/[\s!-/:-@[-`{-~]+/g, '');

/** The key a reply's copies share; the rewrite tag does not count, so "[rewrite] 👍" and "[rewrite] 👎" differ. */
export function keyOf(text: string): string {
  const body = splitRewrite(text).text;

  return squash(body) || bareOf(body);
}

const TABLE_DELIMITER = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;

/** A Markdown table row's cells, without the outer pipes; a pipe after an odd number of backslashes is escaped and stays in its cell. */
function tableCells(line: string): string[] {
  const row = line.trim();
  const cells: string[] = [''];
  let slashes = 0;
  let lastPipe = false;

  for (const char of row) {
    lastPipe = char === '|' && slashes % 2 === 0;

    if (lastPipe) {
      cells.push('');
    } else {
      cells[cells.length - 1] += char;
    }

    slashes = char === '\\' ? slashes + 1 : 0;
  }

  if (row.startsWith('|')) {
    cells.shift();
  }

  if (lastPipe && cells.length > 1) {
    cells.pop();
  }

  return cells.map((cell) => cell.trim());
}

/**
 * The text with each Markdown table outside code written as Claude Code draws a table too wide for its terminal (mechanics M175): each row a
 * record of "Column: cell" lines, an empty cell under an empty column left out, and a table with no rows as its column names alone. `drawn` says
 * which tables, by their index, to write so; the others stay as they are.
 */
export function tableRecords(text: string, drawn: (table: number) => boolean = () => true): string {
  const lines = text.split('\n');
  const out: string[] = [];
  let fence: string | null = null;
  let table = -1;

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const open = /^\s*(`{3,}|~{3,})/.exec(line);

    if (open !== null && (fence === null || (open[1]![0] === fence[0] && open[1]!.length >= fence.length))) {
      fence = fence === null ? open[1]! : null;
    }

    if (fence !== null || !line.includes('|') || !TABLE_DELIMITER.test(lines[index + 1] ?? '') || !(lines[index + 1] ?? '').includes('-')) {
      out.push(line);
      continue;
    }

    const header = tableCells(line);

    if (tableCells(lines[index + 1]!).length !== header.length) {
      out.push(line);
      continue;
    }

    const rows: string[][] = [];
    const from = index;

    for (index += 2; index < lines.length && lines[index]!.includes('|') && lines[index]!.trim() !== ''; index++) {
      const cells = tableCells(lines[index]!);

      rows.push(header.map((_name, column) => cells[column] ?? ''));
    }

    index--;

    if (!drawn(++table)) {
      out.push(...lines.slice(from, index + 1));
      continue;
    }

    if (rows.length === 0) {
      out.push(header.join('\n'));
      continue;
    }

    out.push(
      rows
        .map((cells) =>
          cells
            .flatMap((cell, column) => (header[column] === '' && cell === '' ? [] : [header[column] === '' ? cell : `${header[column]}: ${cell}`]))
            .join('\n'),
        )
        .join('\n\n'),
    );
  }

  return out.join('\n');
}

/** Of a reply with more tables than this, only all its tables drawn as records counts, not each mix of records and boxes. */
const MIXED_TABLES = 3;

/**
 * The keys a transcript copy's screen copy has when the terminal draws its links with their targets (mechanics M130), some or all of its tables
 * as records (M175), or both; its own key left out. The terminal picks a table's drawing by its width, so each mix counts, up to `MIXED_TABLES`
 * tables.
 */
export function drawnKeysOf(text: string): string[] {
  const own = keyOf(text);
  let tables = 0;

  tableRecords(text, () => {
    tables++;
    return false;
  });

  const mixes = tables === 0 ? [] : tables > MIXED_TABLES ? [(1 << tables) - 1] : Array.from({ length: (1 << tables) - 1 }, (_one, mix) => mix + 1);
  const texts = [text, ...mixes.map((mix) => tableRecords(text, (table) => tables > MIXED_TABLES || (mix & (1 << table)) !== 0))];

  return [...new Set(texts.flatMap((one) => [one, drawnLinks(one)]).map(keyOf))].filter((key) => key !== own);
}
