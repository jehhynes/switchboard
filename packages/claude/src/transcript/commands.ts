import { skillListing } from './transcript.js';
import type { TranscriptCursor, TranscriptFile, TranscriptLine } from './file.js';
import type { SlashCommand } from '@switchboard/shared/routes/sessionRoutes';

/**
 * Built-in commands the composer lists before the session's skills: those that finish without opening a menu in the terminal, which the view
 * cannot answer.
 */
export const BUILT_IN_COMMANDS: readonly SlashCommand[] = [
  { name: 'clear', description: 'Clear the conversation history and free up context' },
  { name: 'compact', description: 'Clear the conversation history but keep a summary in context. Optional: /compact [instructions]' },
];

/**
 * A session's slash commands (architecture.md § Slash commands): the built-ins, then the skills its transcript's `skill_listing` attachments name,
 * in their order. The transcript is read from its start, through a cursor the session's other reads also feed, and again from its start when
 * the session's transcript file changes or is replaced.
 */
export class SessionCommands {
  #file: TranscriptFile | null = null;
  #cursor: TranscriptCursor | null = null;
  readonly #skills = new Map<string, string>();

  /** The commands, after the transcript is read to its end in bounded batches. */
  async list(file: TranscriptFile | null): Promise<SlashCommand[]> {
    if (file !== this.#file) {
      this.close();
      this.#file = file;
      this.#cursor = file?.cursor({ at: 0 }, (lines, restarted) => this.#read(lines, restarted)) ?? null;
    }

    if (this.#cursor !== null) {
      await file!.read(this.#cursor);
    }

    const builtIn = new Set(BUILT_IN_COMMANDS.map((command) => command.name));

    return [...BUILT_IN_COMMANDS, ...[...this.#skills].filter(([name]) => !builtIn.has(name)).map(([name, description]) => ({ name, description }))];
  }

  close(): void {
    this.#cursor?.close();
    this.#cursor = null;
    this.#file = null;
    this.#skills.clear();
  }

  #read(lines: readonly TranscriptLine[], restarted: boolean): void {
    if (restarted) {
      this.#skills.clear();
    }

    for (const line of lines) {
      const listing = skillListing(line);

      if (listing === null) {
        continue;
      }

      if (listing.initial) {
        this.#skills.clear();
      }

      for (const skill of listing.skills) {
        this.#skills.set(skill.name, skill.description);
      }
    }
  }
}
