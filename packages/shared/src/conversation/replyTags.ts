/**
 * The tags a reply can carry (architecture.md § Conversation), from claude-collab's `screen-reader.js`, `rewrite.js`, `status.js` and `tts.js`. The screen
 * draws inline code without its backticks, so the screen reader puts them back (`lineText`), and a quoted tag such as "the `[rewrite]` rule"
 * is never the tag.
 */

/**
 * An aside: text Claude wrote only because the harness demanded visible output, shown dimmed. Tagged `[aside]` at the very start of the reply,
 * after any rewrite tag; returns the text without the tag.
 */
export function stripAside(raw: string): { aside: boolean; text: string } {
  const trimmed = raw.trimStart();
  const head = /^(?:\[rewrite\]\s*)?/i.exec(trimmed)![0];
  const lead = /^\[aside\][ \t]*/i.exec(trimmed.slice(head.length));

  return lead === null ? { aside: false, text: raw.trim() } : { aside: true, text: (head + trimmed.slice(head.length + lead[0].length)).trim() };
}

const REWRITE = /^\s*\[rewrite\](?=\s|$)/i;

/** A line that is only the rewrite tag, kept apart when the screen's wrapped lines are joined. */
export const isRewriteLine = (line: string): boolean => /^ {0,3}\[rewrite\][ \t]*$/i.test(line);

/** Whether the text opens with the rewrite tag, and the text without it. */
export function splitRewrite(text: string): { rewrite: boolean; text: string } {
  const match = REWRITE.exec(text);

  return match === null ? { rewrite: false, text } : { rewrite: true, text: text.slice(match[0].length).trim() };
}

/** The `[state]` line, or `[status]`, which earlier sessions write: up to three spaces in, since four or more make an indented code block. */
const STATE_LINE = /^ {0,3}\[(?:state|status)\][ \t]*$/i;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;

/** A line that is only the state tag, kept apart when the screen's wrapped lines are joined. */
export const isStateLine = (line: string): boolean => STATE_LINE.test(line);

/** A state a reply carries (architecture.md § States): its headline, for the list row, and its Markdown body, or null. */
export interface ReplyState {
  headline: string;
  body: string | null;
}

/** Markdown marks at the start of a headline line, which the row would show as text: a heading, a bullet or a quote. */
const HEADLINE_MARKS = /^(?:#{1,6}\s+|[-*+]\s+|>\s*)+/;

/** A state's text split into its first non-empty line, without leading Markdown marks or bold, and the rest, trimmed; null for empty text. */
export function stateParts(text: string): ReplyState | null {
  const trimmed = text.trim();

  if (trimmed === '') {
    return null;
  }

  const [first, ...rest] = trimmed.split('\n');
  // Bold is unwrapped too, so the row shows the words alone.
  const headline = first!.trim().replace(HEADLINE_MARKS, '').replace(/(\*\*|__)(.+?)\1/g, '$2').trim();

  return { headline: headline === '' ? first!.trim() : headline, body: rest.join('\n').trim() || null };
}

/**
 * Splits a reply's text at its first `[state]` or `[status]` line outside fenced code, from claude-collab's `status.js`: the text before it is
 * the reply, the text after it, to the end, the state, or null when it is empty. A tag quoted inline or in a code block is text.
 */
export function splitState(text: string): { reply: string; state: ReplyState | null } {
  const lines = text.split('\n');
  let fence: string | null = null;

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const open = FENCE.exec(line);

    if (open !== null) {
      if (fence === null) {
        fence = open[1]!;
      } else if (open[1]![0] === fence[0] && open[1]!.length >= fence.length && /^ {0,3}[`~]+\s*$/.test(line)) {
        fence = null;
      }

      continue;
    }

    if (fence === null && STATE_LINE.test(line)) {
      return { reply: lines.slice(0, index).join('\n').trim(), state: stateParts(lines.slice(index + 1).join('\n')) };
    }
  }

  return { reply: text, state: null };
}

/** A `[details]` line: up to three spaces in, since four or more make an indented code block. */
const DETAILS_LINE = /^ {0,3}\[details\][ \t]*$/i;

/** A line that is only the details tag, kept apart when the screen's wrapped lines are joined. */
export const isDetailsLine = (line: string): boolean => DETAILS_LINE.test(line);

/**
 * A reply's primary response (architecture.md § Conversation), from claude-collab's `[details]` line: the text before its first `[details]`
 * line outside fenced code, with the rest its details. Only that line splits a reply: with none, the whole reply is primary. Null when nothing
 * comes before it. `text` is the reply without the `[details]` line.
 */
export function splitPrimary(text: string): { primary: string | null; text: string } {
  const lines = text.split('\n');
  let fence: string | null = null;

  for (let index = 0; index < lines.length; index++) {
    const line = lines[index]!;
    const open = FENCE.exec(line);

    if (open !== null) {
      if (fence === null) {
        fence = open[1]!;
      } else if (open[1]![0] === fence[0] && open[1]!.length >= fence.length && /^ {0,3}[`~]+\s*$/.test(line)) {
        fence = null;
      }

      continue;
    }

    if (fence === null && DETAILS_LINE.test(line)) {
      const before = lines.slice(0, index).join('\n').trim();
      const after = lines.slice(index + 1).join('\n').trim();

      return { primary: before === '' ? null : before, text: [before, after].filter((part) => part !== '').join('\n\n') };
    }
  }

  // Only blank lines go from the start, so a first line indented as code stays indented.
  const trimmed = text.replace(/^(?:[ \t]*\n)+/, '').trimEnd();

  return { primary: trimmed.trim() === '' ? null : trimmed, text: trimmed };
}


/** The ranges of fenced code blocks and inline code spans, where a marker is only text. */
function codeRanges(text: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  let fence: { start: number; mark: string } | null = null;
  let at = 0;

  for (const line of text.split('\n')) {
    const end = at + line.length;
    const open = FENCE.exec(line);

    if (fence !== null) {
      if (open !== null && open[1]![0] === fence.mark[0] && open[1]!.length >= fence.mark.length && /^ {0,3}[`~]+\s*$/.test(line)) {
        ranges.push([fence.start, end]);
        fence = null;
      }
    } else if (open !== null) {
      fence = { start: at, mark: open[1]! };
    } else {
      for (const span of line.matchAll(/(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g)) {
        ranges.push([at + span.index, at + span.index + span[0].length]);
      }
    }

    at = end + 1;
  }

  if (fence !== null) {
    ranges.push([fence.start, text.length]);
  }

  return ranges;
}

/** A reply's parts: an aside or a reply, whether it rewrites the previous reply, its text without the tags, and the state it carries. */
export interface ParsedReply {
  kind: 'reply' | 'aside';
  rewrite: boolean;
  /** Empty for a reply that is only a state. */
  opening: string;
  state: ReplyState | null;
  /** The primary response (`splitPrimary`), shown first, which `opening` holds too, without the `[details]` line. Null for an aside or a reply with none. */
  primaryResponse: string | null;
  /** The artifact tags, which `opening` and `state` leave out, in order (architecture.md § Artifacts). */
  artifacts: ArtifactTag[];
}

/** An artifact tag's file (architecture.md § Artifacts): its path as written, absolute or relative to the session's folder, and the title and kind it gives, null for none. */
export interface ArtifactTag {
  path: string;
  title: string | null;
  kind: string | null;
}

/** An artifact tag: `[artifact: <path>]`, optionally with ` | title: <title>` and ` | kind: <kind>`, alone on its line, up to three spaces in. */
const ARTIFACT_LINE = /^ {0,3}\[artifact:[ \t]*([^\]\n]+?)[ \t]*\][ \t\r]*$/i;
/** An artifact tag still being drawn on the text's last line. */
const OPEN_ARTIFACT = /^ {0,3}\[artifact(?::[^\]\n]*)?$/i;

/** A line that is a whole artifact tag, kept apart when the screen's wrapped lines are joined. */
export const isArtifactLine = (line: string): boolean => ARTIFACT_LINE.test(line);
/** A line that starts an artifact tag, which the screen may wrap onto the lines after it. */
export const startsArtifactLine = (line: string): boolean => /^ {0,3}\[artifact:/i.test(line);

/** The parts of an artifact tag's text, or null for a tag that names no path. */
function artifactTag(inner: string): ArtifactTag | null {
  const [first = '', ...rest] = inner.split(/[ \t]+\|[ \t]+/);
  // A path may be wrapped in backticks, quotes or angle brackets, as Markdown writes one with spaces.
  const bare = first.trim();
  const wrapped = /^(`+)(.+)\1$/.exec(bare) ?? /^"(.+)"$/.exec(bare) ?? /^'(.+)'$/.exec(bare) ?? /^<(.+)>$/.exec(bare);
  const path = (wrapped === null ? bare : wrapped[wrapped.length - 1]!).trim();
  const fields: Record<string, string> = {};

  for (const part of rest) {
    const field = /^(title|kind):\s*(.*?)\s*$/i.exec(part);

    if (field !== null && field[2] !== '') {
      fields[field[1]!.toLowerCase()] = field[2]!;
    }
  }

  return path === '' || path.length > 4096 ? null : { path, title: fields['title'] ?? null, kind: fields['kind'] ?? null };
}

/** The lines that lie in a code span running across lines of one paragraph, such as one that quotes a tag on a line of its own. */
function spannedLines(lines: string[], fenced: boolean[]): Set<number> {
  const spanned = new Set<number>();
  let start = 0;

  for (let index = 0; index <= lines.length; index++) {
    if (index < lines.length && lines[index]!.trim() !== '' && !fenced[index]) {
      continue;
    }

    const block = lines.slice(start, index);
    const offsets: number[] = [];
    let at = 0;

    for (const line of block) {
      offsets.push(at);
      at += line.length + 1;
    }

    // An escaped backtick opens no code span.
    for (const span of block.join('\n').replace(/\\`/g, '\\x').matchAll(/(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g)) {
      if (span[0].includes('\n')) {
        const end = span.index + span[0].length;

        block.forEach((line, offset) => {
          if (offsets[offset]! < end && offsets[offset]! + line.length > span.index) {
            spanned.add(start + offset);
          }
        });
      }
    }

    start = index + 1;
  }

  return spanned;
}

/** Whether a tag's path names a folder: it ends in a slash, or its last part has no extension, as `.wip` or `docs`. */
export const folderTag = (path: string): boolean => !((path.split(/[\\/]/).pop() ?? '').lastIndexOf('.') > 0);

/**
 * The artifact tags of a text (architecture.md § Artifacts), in order, and the text without their lines. Only a tag alone on its line outside
 * code counts, so a reply that quotes the tag inline or in a code block, as when it explains the rule, keeps it as text. A tag that names a
 * folder (`folderTag`) is no artifact: it stays in the text as a link to the folder, which the page opens in the Changes tab's explorer. The
 * rest of the text is kept as written, but for a blank line a removed tag would leave doubled.
 */
export function splitArtifacts(text: string): { artifacts: ArtifactTag[]; text: string } {
  if (!/\[artifact:/i.test(text)) {
    return { artifacts: [], text };
  }

  const lines = text.split('\n');
  const fenced: boolean[] = [];
  let fence: string | null = null;

  for (const line of lines) {
    const open = FENCE.exec(line);

    fenced.push(fence !== null || open !== null);

    if (open !== null) {
      if (fence === null) {
        fence = open[1]!;
      } else if (open[1]![0] === fence[0] && open[1]!.length >= fence.length && /^ {0,3}[`~]+\s*$/.test(line)) {
        fence = null;
      }
    }
  }

  const spanned = spannedLines(lines, fenced);
  const kept: string[] = [];
  const artifacts: ArtifactTag[] = [];
  let removed = false;
  let folders = 0;

  lines.forEach((line, index) => {
    const tag = fenced[index] || spanned.has(index) ? null : ARTIFACT_LINE.exec(line);
    const parsed = tag === null ? null : artifactTag(tag[1]!);

    if (parsed !== null && folderTag(parsed.path)) {
      kept.push(`[${(parsed.title ?? parsed.path).replace(/[[\]\\]/g, '\\$&')}](<${parsed.path.replace(/[<>]/g, encodeURIComponent)}>)`);
      removed = false;
      folders++;
    } else if (parsed !== null) {
      artifacts.push(parsed);
      removed = true;
    } else if (!(removed && line.trim() === '' && (kept.length === 0 || kept.at(-1)!.trim() === ''))) {
      kept.push(line);
      removed = false;
    }
  });

  return artifacts.length === 0 && folders === 0 ? { artifacts, text } : { artifacts, text: kept.join('\n').trim() };
}

/** A heard tag, `<!--heard:X=Y-->`: the recogniser heard X where the operator meant the term Y. */
export interface HeardTag {
  heard: string;
  meant: string;
}

/** A heard tag; each side at most 100 characters, as a term is short. */
const HEARD_TAG = /<!--\s*heard:\s*([^=\n]{1,100}?)\s*=\s*([^\n]{1,100}?)\s*-->/gi;

/**
 * The heard tags of a text, which sessions wrote while the server's dictation boosted the terms they named, and the text without them, a tag alone on
 * its line with its line, so the view still hides them. A tag in inline code or a fenced code block, as when a reply explains the rule, is text.
 */
export function splitHeard(text: string): { heard: HeardTag[]; text: string } {
  const code = codeRanges(text);
  const tags = [...text.matchAll(HEARD_TAG)].filter((tag) => !code.some(([start, end]) => tag.index >= start && tag.index < end));

  if (tags.length === 0) {
    return { heard: [], text };
  }

  let without = text;

  for (const tag of [...tags].reverse()) {
    const lineStart = without.lastIndexOf('\n', tag.index - 1) + 1;
    const lineEnd = without.indexOf('\n', tag.index + tag[0].length);
    const end = lineEnd === -1 ? without.length : lineEnd;
    const alone = without.slice(lineStart, tag.index).trim() === '' && without.slice(tag.index + tag[0].length, end).trim() === '';

    without = alone ? without.slice(0, lineStart) + without.slice(lineEnd === -1 ? end : end + 1) : without.slice(0, tag.index).replace(/[ \t]+$/, '') + without.slice(tag.index + tag[0].length);
  }

  return { heard: tags.map((tag) => ({ heard: tag[1]!.trim(), meant: tag[2]!.trim() })).filter((tag) => tag.heard !== '' && tag.meant !== ''), text: without.trim() };
}

/** Splits a reply's text into its parts. Every session is read as if it carries the current conversation rules. */
export function parseReply(text: string): ParsedReply {
  const { artifacts, text: untagged } = splitArtifacts(text);
  const { reply, state } = splitState(untagged);
  const { aside, text: unaside } = stripAside(reply);
  const { rewrite, text: rewritten } = splitRewrite(unaside);
  const { text: unheard } = splitHeard(rewritten);
  const { primary, text: body } = splitPrimary(unheard);

  return { kind: aside ? 'aside' : 'reply', rewrite: rewrite && !aside, opening: body.trim(), state, primaryResponse: aside ? null : primary, artifacts };
}

const TAG_WORDS = ['aside', 'rewrite', 'state', 'status', 'details', 'artifact'];

/**
 * Whether the text's last line ends in a tag or an HTML comment still being drawn, such as "Done. <!--as" or "[asi": read now, it would be
 * published and then again under another key once the tag is complete.
 */
export function endsInOpenTag(text: string): boolean {
  const last = text.trimEnd().split('\n').at(-1) ?? '';
  const open = /(?:^|\s)\[([a-z]*)$/i.exec(last) ?? /\[(\/[a-z]*)$/i.exec(last);

  if ((open !== null && TAG_WORDS.some((word) => word.startsWith(open[1]!.toLowerCase()))) || OPEN_ARTIFACT.test(last)) {
    return true;
  }

  const comment = last.lastIndexOf('<!--');

  return (comment !== -1 && !last.includes('-->', comment + 4)) || /<!?-?$/.test(last);
}
