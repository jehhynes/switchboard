// Continue on another provider…: a Claude session's user and assistant messages, read from its transcripts as the conversation reads them.
import type { CarriedMessage } from '@volant/domain/conversation/handoff';
import type { Session } from '@volant/domain/model';
import { findTranscript } from '../sessions/transcript.js';
import { CLAUDE_ALIASES } from '../settings.js';
import { claudeModel, claudeModelIds } from './context.js';
import { TranscriptFile } from './file.js';
import type { TranscriptLine } from './file.js';
import { parseLine } from './transcript.js';

/**
 * The messages of one transcript's lines, in order: each message Claude received from the operator, and each reply, whose lines Claude Code
 * writes one per content block, joined per API message. Copies of messages sent while Claude was busy (`sent`) are left out: the line where
 * Claude received each is kept.
 */
export function transcriptMessages(lines: readonly TranscriptLine[]): CarriedMessage[] {
  const messages: CarriedMessage[] = [];
  let reply: string | null = null;

  for (const line of lines) {
    const { entry } = parseLine(line);

    if (entry?.kind === 'message') {
      messages.push({ role: 'user', text: entry.text });
      reply = null;
    } else if (entry?.kind === 'reply' && saidText(line)) {
      const last = messages.at(-1);

      if (last?.role === 'assistant' && entry.messageId !== null && entry.messageId === reply) {
        last.text = `${last.text}\n\n${entry.text}`;
      } else {
        messages.push({ role: 'assistant', text: entry.text });
      }

      reply = entry.messageId;
    }
  }

  return messages;
}

/** Whether an assistant line holds text: the conversation shows thinking that Claude Code displays as updates as a reply, which is not carried. */
function saidText(line: TranscriptLine): boolean {
  const content = (line.json?.['message'] as { content?: unknown } | undefined)?.content;

  return Array.isArray(content) && content.some((block: unknown) => typeof block === 'object' && block !== null && (block as Record<string, unknown>)['type'] === 'text' && String((block as Record<string, unknown>)['text'] ?? '').trim() !== '');
}

/** Every line of a transcript file, read in bounded batches that let other work run between them. */
async function readLines(path: string): Promise<TranscriptLine[]> {
  const file = new TranscriptFile(path);
  const lines: TranscriptLine[] = [];
  const cursor = file.cursor({ at: 0 }, (batch) => lines.push(...batch));

  try {
    await file.read(cursor);
  } finally {
    cursor.close();
  }

  return lines;
}

/**
 * A Claude session's messages from the transcripts of each copy it ran as, oldest first: the IDs a `/clear` or `/resume` in its terminal
 * retired, then its current one. A retired copy whose transcript is gone is passed over; a current one gone is why not.
 */
export async function exportClaude(projectsDir: string, session: Pick<Session, 'nativeSessionId' | 'retiredIds' | 'cwd'>): Promise<CarriedMessage[] | { error: string }> {
  if (session.nativeSessionId === null) {
    return [];
  }

  const current = findTranscript(projectsDir, session.cwd, session.nativeSessionId)?.path;

  if (current === undefined) {
    return { error: `Claude Code has no transcript of session ${session.nativeSessionId}.` };
  }

  const paths = [...session.retiredIds.flatMap((id) => findTranscript(projectsDir, session.cwd, id)?.path ?? []), current];

  const messages: CarriedMessage[] = [];

  try {
    for (const path of paths) {
      messages.push(...transcriptMessages(await readLines(path)));
    }
  } catch (error) {
    return { error: `Claude Code's transcript could not be read: ${(error as Error).message}` };
  }

  return messages;
}

/**
 * A Claude model's context window, from the model table the context meter reads: a model ID's own, or an alias's, which follows its family's
 * newest model; null for a model the table does not know.
 */
export function claudeWindow(model: string): number | null {
  const known = claudeModel(model);

  if (known !== null) {
    return known.window;
  }

  const alias = /^(\w+)(\[1m\])?$/i.exec(model.trim());

  if (alias === null || !CLAUDE_ALIASES.includes(model.trim().toLowerCase())) {
    return null;
  }

  const newest = claudeModelIds().filter((id) => id.startsWith(`claude-${alias[1]!.toLowerCase()}-`)).at(-1);

  return newest === undefined ? null : claudeModel(`${newest}${alias[2] ?? ''}`)!.window;
}
