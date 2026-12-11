// Continue on another provider…: the conversation a new session in another provider reads first, its size against the target's context
// window, and the new session's first message. Pure: providers export the messages, the server writes the file and starts the session.

/** A user or assistant message of a session's conversation, as text, read from its provider's own transcript. */
export interface CarriedMessage {
  role: 'user' | 'assistant';
  text: string;
}

/** A session of the work item as the handoff file carries it: its provider's label, its start, and its messages or why they could not be read. */
export interface CarriedSession {
  provider: string;
  startedAt: number;
  carried: CarriedMessage[] | { error: string };
}

/** The share of the target's context window kept for the new session's own work. */
export const HANDOFF_MARGIN = 0.3;

/** A text's size in tokens, counted as its characters divided by 4. */
export function tokensOf(text: string): number {
  return Math.ceil(text.length / 4);
}

/** The most tokens of messages a context window of `window` tokens takes, keeping `HANDOFF_MARGIN` for the new session's work. */
export function roomIn(window: number): number {
  return Math.floor(window * (1 - HANDOFF_MARGIN));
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

/**
 * The handoff file: a line saying what it leaves out, then each session with messages or a read failure, oldest first, under a heading naming its
 * provider and start time, each message under its role.
 */
export function handoffMarkdown(sessions: readonly CarriedSession[]): string {
  const parts = ['# Conversation so far', '', "This file holds the user and assistant messages of this work item's sessions, oldest first. Tool calls, tool results, thinking and attached files are left out."];

  for (const session of sessions) {
    if (Array.isArray(session.carried) && session.carried.length === 0) {
      continue;
    }

    parts.push('', `## ${session.provider} session, started ${utcMinute(session.startedAt)}`);

    if (!Array.isArray(session.carried)) {
      parts.push('', `Volant Code could not read this session's messages: ${session.carried.error}`);
      continue;
    }

    for (const message of session.carried) {
      parts.push('', `### ${message.role === 'user' ? 'User' : 'Assistant'}`, '', message.text.trim());
    }
  }

  return `${parts.join('\n')}\n`;
}

/** How many messages the sessions carry. */
export function carriedCount(sessions: readonly CarriedSession[]): number {
  return sessions.reduce((sum, session) => sum + (Array.isArray(session.carried) ? session.carried.length : 0), 0);
}

/** Whether `tokens` fit a context window of `window`; false when the window is not known. */
export function fits(tokens: number, window: number | null): boolean {
  return window !== null && tokens <= roomIn(window);
}

/** What the dialog says of the size against a target, `provider` its label and `model` the model's: whether it fits and, when not, how much does. */
export function fitText(tokens: number, provider: string, model: string, window: number | null): string {
  const size = `About ${aboutTokens(tokens)} tokens of messages`;

  if (window === null) {
    return `${size}; Volant Code does not know how much ${model} takes.`;
  }

  return fits(tokens, window)
    ? `${size}; fits ${provider}'s ${count(window)}.`
    : `${size}; ${provider}'s ${count(window)} takes at most ${count(roomIn(window))}, keeping ${HANDOFF_MARGIN * 100}% for the new session's work.`;
}

/** The new session's first message: read the file at `path` and continue, then the operator's note when given. */
export function handoffPrompt(path: string, note: string | null): string {
  const instruction = `Continue this work item from its earlier sessions. First read ${path}: it holds their user and assistant messages, oldest first, without tool calls, tool results, thinking or attached files. Check the worktree before you rely on what they say about its files.`;
  const added = note?.trim() ?? '';

  return added === '' ? instruction : `${instruction}\n\n${added}`;
}
