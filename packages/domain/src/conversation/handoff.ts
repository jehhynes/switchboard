// Continue on another provider…: the conversation a new session in another provider reads first, its size against the target's context
// window, and the new session's first message. Pure: providers export the entries, the server writes the file and starts the session.

/** A user or assistant message of a session's conversation, as text, read from its provider's own transcript. */
export interface CarriedMessage {
  role: 'user' | 'assistant';
  text: string;
}

/** A tool call of a session, as one line naming the tool and what it acted on; `error`, clipped, when it failed or was refused. */
export interface CarriedTool {
  role: 'tool';
  text: string;
  error?: string;
}

/** What a session's transcript carries, in order: its messages and its tool calls. */
export type CarriedEntry = CarriedMessage | CarriedTool;

/** A session of the work item as the handoff file carries it: its provider's label, its start, and its entries or why they could not be read. */
export interface CarriedSession {
  provider: string;
  startedAt: number;
  carried: CarriedEntry[] | { error: string };
}

/** The share of the target's context window kept for the new session's own work. */
export const HANDOFF_MARGIN = 0.3;

/**
 * The most tokens the new session is told to read before it starts. A longer conversation's other entries follow in the file, for the new
 * session to read when it needs them.
 */
export const READ_FIRST_TOKENS = 300_000;

/** The longest tool line, in characters, and the longest error kept for a failed call. */
const TOOL_CHARS = 200;
const ERROR_CHARS = 300;

/** A text's size in tokens, counted as its characters divided by 4. */
export function tokensOf(text: string): number {
  return Math.ceil(text.length / 4);
}

/** The most tokens of messages a context window of `window` tokens takes, keeping `HANDOFF_MARGIN` for the new session's work. */
export function roomIn(window: number): number {
  return Math.floor(window * (1 - HANDOFF_MARGIN));
}

/** The most tokens a new session with a context window of `window` reads first: `READ_FIRST_TOKENS`, or less when the window takes less. */
export function readBudget(window: number): number {
  return Math.min(READ_FIRST_TOKENS, roomIn(window));
}

/** A text on one line, its runs of white space each made one space. */
const oneLine = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** A tool call's line: `name: target` on one line, at most `TOOL_CHARS` long; the name alone without a target. */
export function toolLine(name: string, target: string): string {
  const line = oneLine(target === '' ? name : `${name}: ${target}`);

  return line.length <= TOOL_CHARS ? line : `${line.slice(0, TOOL_CHARS - 1)}…`;
}

/** A failed call's error on one line, at most `ERROR_CHARS` long: its start, which names the failure, and its end, where output ends. */
export function toolError(text: string): string {
  const line = oneLine(text);
  const head = Math.floor(ERROR_CHARS / 3);

  return line.length <= ERROR_CHARS ? line : `${line.slice(0, head)} … ${line.slice(line.length - (ERROR_CHARS - head - 3))}`;
}

/** The fields of a tool's input that name what it acts on, the first one present taken. */
const TARGET_KEYS = ['command', 'cmd', 'file_path', 'notebook_path', 'path', 'pattern', 'url', 'query', 'skill', 'description', 'prompt'];

/** What a tool's input acts on: the first of `TARGET_KEYS` it holds as text, else its first text field; '' for none. */
export function toolTarget(input: unknown): string {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return typeof input === 'string' ? input : '';
  }

  const fields = input as Record<string, unknown>;
  const key = TARGET_KEYS.find((one) => typeof fields[one] === 'string' && fields[one] !== '');
  const value = key === undefined ? Object.values(fields).find((one) => typeof one === 'string' && one !== '') : fields[key];

  return typeof value === 'string' ? value : '';
}

const count = (value: number): string => value.toLocaleString('en-US');

/** A size as the dialog and History word it: exact below 1,000, else to the nearest hundred. */
export function aboutTokens(tokens: number): string {
  return count(tokens < 1_000 ? tokens : Math.round(tokens / 100) * 100);
}

/** A time as the file's headings give it, in UTC to the minute, such as `2026-12-11 10:20 UTC`. */
function utcMinute(at: number): string {
  return `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
}

/** One entry of the conversation, or a session that could not be read, with the session it belongs to. */
type Item = { session: number; entry: CarriedEntry } | { session: number; error: string };

/** The file's text, the number of its last line the new session reads first (null when it reads all of it), and that part's size. */
export interface HandoffFile {
  markdown: string;
  readThrough: number | null;
  readTokens: number;
}

/** Where entries of the part read first were left out: how many, which the rest of the file holds. */
type Gap = { gap: number };

/**
 * The lines of `parts`, oldest first: each session's heading at `level` when its first item comes, each message under its role a level below,
 * each run of tool calls as a list under a Tool calls heading, and a note for each gap.
 */
function itemLines(parts: readonly (Item | Gap)[], sessions: readonly CarriedSession[], level: number): string[] {
  const lines: string[] = [];
  const heading = '#'.repeat(level);
  let session = -1;
  let inTools = false;

  for (const part of parts) {
    if ('gap' in part) {
      inTools = false;
      lines.push('', `(${part.gap} ${part.gap === 1 ? 'entry' : 'entries'} left out here: see ${LEFT_OUT}.)`);
      continue;
    }

    if (part.session !== session) {
      session = part.session;
      inTools = false;
      lines.push('', `${heading} ${sessions[session]!.provider} session, started ${utcMinute(sessions[session]!.startedAt)}`);
    }

    if ('error' in part) {
      lines.push('', `Volant Code could not read this session's messages: ${part.error}`);
    } else if (part.entry.role === 'tool') {
      if (!inTools) {
        lines.push('', `${heading}# Tool calls`, '');
        inTools = true;
      }

      lines.push(`- ${part.entry.text}${part.entry.error === undefined ? '' : ` (failed: ${part.entry.error})`}`);
    } else {
      inTools = false;
      lines.push('', `${heading}# ${part.entry.role === 'user' ? 'User' : 'Assistant'}`, '', part.entry.text.trim());
    }
  }

  return lines;
}

const INTRO = "This file holds this work item's sessions: their user and assistant messages, and a line for each tool call with the error of one that failed. Tool output, thinking and attached files are left out.";

/** The heading of the long file's second part. */
const LEFT_OUT = 'Left out above';

/**
 * The indexes of `items` the new session reads first, in the order they were chosen: the first request and any session that could not be
 * read, then the user's messages, the assistant's and the tool calls, each newest first until one does not fit `budget` with `used` tokens
 * taken. Each entry is sized as it is written alone, with its session's heading, which leaves room for gap notes.
 */
function chosen(items: readonly Item[], sessions: readonly CarriedSession[], first: number, used: number, budget: number): number[] {
  const picked: number[] = [];
  const size = (index: number) => tokensOf(itemLines([items[index]!], sessions, 3).join('\n'));
  const take = (index: number) => {
    picked.push(index);
    used += size(index);
  };

  items.forEach((item, index) => (index === first || 'error' in item ? take(index) : undefined));

  for (const role of ['user', 'assistant', 'tool'] as const) {
    for (let index = items.length - 1; index >= 0; index--) {
      const item = items[index]!;

      if (index === first || !('entry' in item) || item.entry.role !== role) {
        continue;
      }

      if (used + size(index) > budget) {
        break;
      }

      take(index);
    }
  }

  return picked;
}

/** The chosen items in order, with a gap for each run left out between them. */
function withGaps(items: readonly Item[], kept: ReadonlySet<number>): (Item | Gap)[] {
  const parts: (Item | Gap)[] = [];
  let gap = 0;

  items.forEach((item, index) => {
    if (kept.has(index)) {
      parts.push(...(gap === 0 ? [] : [{ gap }]), item);
      gap = 0;
    } else {
      gap++;
    }
  });

  return gap === 0 ? parts : [...parts, { gap }];
}

/**
 * The handoff file. A conversation of at most `budget` tokens is each session oldest first, its entries under it. A longer one starts with
 * what the new session reads first, in order with a note where entries were left out: the first request, then as many of the user's
 * messages, the assistant's and the tool calls as fit, in that order of importance and each newest first. The entries left out follow, oldest
 * first.
 */
export function handoffFile(sessions: readonly CarriedSession[], budget = READ_FIRST_TOKENS): HandoffFile {
  const items: Item[] = sessions.flatMap((one, session): Item[] => (Array.isArray(one.carried) ? one.carried.map((entry) => ({ session, entry })) : [{ session, error: one.carried.error }]));
  const whole = ['# Conversation so far', '', INTRO, ...itemLines(items, sessions, 2)];
  const markdown = `${whole.join('\n')}\n`;

  if (tokensOf(markdown) <= budget) {
    return { markdown, readThrough: null, readTokens: tokensOf(markdown) };
  }

  const first = items.findIndex((item) => 'entry' in item && item.entry.role === 'user');
  const head = ['# Conversation so far', '', INTRO, '', '## Read first', '', `The first request, then the user's messages, the assistant's and the tool calls that fit, each newest first, shown in order. The entries left out are under ${LEFT_OUT}.`];
  const picked = chosen(items, sessions, first, tokensOf(head.join('\n')), budget);
  const render = () => [...head, ...itemLines(withGaps(items, new Set(picked)), sessions, 3)].join('\n');
  let readFirst = render();

  // Gap notes and shared headings can tip the estimate over: the entry chosen last goes first, though never the first request.
  while (tokensOf(readFirst) > budget) {
    const last = picked.lastIndexOf(picked.filter((index) => index !== first).at(-1) ?? -1);

    if (last === -1) {
      break;
    }

    picked.splice(last, 1);
    readFirst = render();
  }

  const kept = new Set(picked);
  const rest = items.filter((_, index) => !kept.has(index));

  // Nothing left to read first, or not one user or assistant message of it: the whole file stands, for the fit check to refuse.
  if (rest.length === 0 || !picked.some((index) => { const item = items[index]!; return 'entry' in item && item.entry.role !== 'tool'; })) {
    return { markdown, readThrough: null, readTokens: tokensOf(markdown) };
  }

  const tail = ['', `## ${LEFT_OUT}`, '', 'The entries left out of Read first, oldest first.', ...itemLines(rest, sessions, 3)].join('\n');

  return { markdown: `${readFirst}\n${tail}\n`, readThrough: readFirst.split('\n').length, readTokens: tokensOf(readFirst) };
}

/** How many messages the sessions carry, not counting tool calls. */
export function carriedCount(sessions: readonly CarriedSession[]): number {
  return sessions.reduce((sum, session) => sum + (Array.isArray(session.carried) ? session.carried.filter((entry) => entry.role !== 'tool').length : 0), 0);
}

/** Whether `tokens` fit a context window of `window`; false when the window is not known. */
export function fits(tokens: number, window: number | null): boolean {
  return window !== null && tokens <= roomIn(window);
}

/**
 * What the dialog says of the file's size against a target, `provider` its label and `model` the model's, `readTokens` the part the new
 * session reads first: whether that fits and, when not, how much does; and, for a long conversation, what it reads first.
 */
export function fitText(tokens: number, readTokens: number, provider: string, model: string, window: number | null): string {
  const size = `About ${aboutTokens(tokens)} tokens of messages`;

  if (window === null) {
    return `${size}; Volant Code does not know how much ${model} takes.`;
  }

  if (!fits(readTokens, window)) {
    return `${size}; ${provider}'s ${count(window)} takes at most ${count(roomIn(window))}, keeping ${HANDOFF_MARGIN * 100}% for the new session's work.`;
  }

  return readTokens >= tokens ? `${size}; fits ${provider}'s ${count(window)}.` : `${size}; the new session reads about ${aboutTokens(readTokens)} first, the user's messages ahead of the assistant's and the tool calls, and the rest when it needs them.`;
}

/**
 * The new session's first message: read the file at `path` and continue, through line `readThrough` first when the file holds entries left
 * out after it, then the operator's note when given.
 */
export function handoffPrompt(path: string, readThrough: number | null, note: string | null): string {
  const read =
    readThrough === null
      ? `First read ${path}: it holds their user and assistant messages and a line for each tool call they made, oldest first.`
      : `First read ${path} through line ${readThrough}: it holds the first request, then as many of the user's messages, the assistant's and the tool calls as fit, each newest first, shown in order with a note where entries were left out. The lines after it hold those entries, oldest first; read them when you need them.`;
  const instruction = `Continue this work item from its earlier sessions. ${read} Tool output is left out: check the worktree before you rely on what they say about its files.`;
  const added = note?.trim() ?? '';

  return added === '' ? instruction : `${instruction}\n\n${added}`;
}
