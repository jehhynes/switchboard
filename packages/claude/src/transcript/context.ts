import type { ContextParts, ContextView } from '@volant/shared/routes/sessionRoutes';
import type { TranscriptCursor, TranscriptFile, TranscriptLine } from './file.js';

/** A Claude model's context window, as Claude Code's model table gives it. */
interface ClaudeModel {
  window: number;
  /** The window with the `[1m]` suffix or the 1M beta, where larger than `window`. */
  long: number;
}

const K200 = 200_000;
const M1 = 1_000_000;
const CLAUDE_MODELS: Record<string, ClaudeModel> = {
  'claude-3-5-haiku': { window: K200, long: K200 },
  'claude-3-7-sonnet': { window: K200, long: M1 },
  'claude-haiku-4-5': { window: K200, long: K200 },
  'claude-sonnet-4': { window: K200, long: M1 },
  'claude-sonnet-4-0': { window: K200, long: M1 },
  'claude-sonnet-4-5': { window: K200, long: M1 },
  'claude-sonnet-4-6': { window: K200, long: M1 },
  'claude-opus-4': { window: K200, long: K200 },
  'claude-opus-4-0': { window: K200, long: K200 },
  'claude-opus-4-1': { window: K200, long: K200 },
  'claude-opus-4-5': { window: K200, long: K200 },
  'claude-opus-4-6': { window: K200, long: M1 },
  'claude-opus-4-7': { window: M1, long: M1 },
  'claude-opus-4-8': { window: M1, long: M1 },
  'claude-opus-5': { window: M1, long: M1 },
  'claude-opus-5-5': { window: M1, long: M1 },
  'claude-sonnet-5': { window: M1, long: M1 },
  'claude-sonnet-5-5': { window: M1, long: M1 },
  'claude-haiku-5-5': { window: M1, long: M1 },
  'claude-fable-5': { window: M1, long: M1 },
  'claude-fable-5-1': { window: M1, long: M1 },
  'claude-fable-5-2': { window: M1, long: M1 },
  'claude-mythos-5': { window: M1, long: M1 },
  'claude-mythos-5-1': { window: M1, long: M1 },
  'claude-mythos-5-2': { window: M1, long: M1 },
};

/** The model IDs the table knows, oldest first within each family. */
export function claudeModelIds(): string[] {
  return Object.keys(CLAUDE_MODELS);
}

/**
 * A Claude model's entry: its ID without a provider prefix (`anthropic.`, `us.anthropic.`), a date suffix or a `[1m]` suffix; with the suffix,
 * its long window. Null for a model Volant Code does not know.
 */
export function claudeModel(model: string | null | undefined): ClaudeModel | null {
  if (typeof model !== 'string') {
    return null;
  }

  const long = /\[1m\]\s*$/i.test(model);
  const id = model.trim().toLowerCase().replace(/\[1m\]$/, '').replace(/^(?:[a-z]{2}\.)?anthropic\./, '').replace(/[-@]\d{8}(?:-v\d+(?::\d+)?)?$/, '').replace(/-v\d+(?::\d+)?$/, '');
  const known = CLAUDE_MODELS[id];

  return known === undefined ? null : long ? { ...known, window: known.long } : known;
}

/**
 * A Claude session's context: `used` tokens of its latest request against its model's window, which a size past the standard window shows is the
 * long one.
 */
export function claudeContext(used: number, model: string | null): ContextView {
  const known = claudeModel(model);

  if (known === null) {
    return { used, window: null, model };
  }

  return { used, window: used > known.window ? Math.max(known.window, known.long) : known.window, model };
}

/** How much of a transcript's end the first read looks through for the latest request's usage. */
export const CONTEXT_TAIL_BYTES = 4 * 1024 * 1024;

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json => typeof value === 'object' && value !== null && !Array.isArray(value);
const count = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : 0);

/**
 * What a transcript line says about the context: the size of the request a main-chain assistant line answered,
 * its input with the cache read and written plus its output, as Claude Code's own panel counts it, and its model; for a compaction's boundary
 * line, the size after it, null when it gives none; null for any other line. A request also gives its tokens by kind and its effort where the
 * line has one (undocumented).
 */
export function contextOfLine(line: TranscriptLine): { used: number | null; model?: string | null; parts?: ContextParts; effort?: string | null } | null {
  if (!line.text.includes('"usage"') && !line.text.includes('compact_boundary')) {
    return null;
  }

  const raw = line.json;

  if (raw === null || raw['isSidechain'] === true) {
    return null;
  }

  if (raw['type'] === 'system' && raw['subtype'] === 'compact_boundary') {
    const meta = isObject(raw['compactMetadata']) ? raw['compactMetadata'] : {};
    const after = meta['postTokens'];

    return { used: typeof after === 'number' && after > 0 ? after : null };
  }

  const message = isObject(raw['message']) ? raw['message'] : null;
  const usage = message !== null && isObject(message['usage']) ? message['usage'] : null;

  if (raw['type'] !== 'assistant' || usage === null || message?.['model'] === '<synthetic>' || raw['isApiErrorMessage'] === true) {
    return null;
  }

  const parts = { cacheRead: count(usage['cache_read_input_tokens']), cacheWrite: count(usage['cache_creation_input_tokens']), input: count(usage['input_tokens']), output: count(usage['output_tokens']), reasoning: null };
  const used = parts.input + parts.cacheWrite + parts.cacheRead + parts.output;

  return used === 0 ? null : { used, model: typeof message!['model'] === 'string' ? message!['model'] : null, parts, effort: typeof raw['effort'] === 'string' ? raw['effort'] : null };
}

/**
 * The context meter's details from a Claude transcript, read when the page asks for them: the latest main-chain request's model, effort and
 * tokens by kind, each from the last `CONTEXT_TAIL_BYTES` of the file only, null when not there.
 */
export function transcriptDetails(file: TranscriptFile | null): { model: string | null; effort: string | null; parts: ContextParts | null } {
  const details = { model: null as string | null, effort: null as string | null, parts: null as ContextParts | null };

  for (const line of file?.tail(CONTEXT_TAIL_BYTES) ?? []) {
    const found = contextOfLine(line);

    if (found?.parts !== undefined) {
      details.model = found.model ?? details.model;
      details.effort = found.effort ?? null;
      details.parts = found.parts;
    }
  }

  return details;
}

/**
 * A Claude session's context size, read from its transcript: the latest main-chain request's size, the first
 * time from the last `CONTEXT_TAIL_BYTES` of the file and then from what was appended, so a server restart reads it again without a turn. A new
 * transcript file, after `/clear` or a resume, starts unknown, and so does a replaced one, read again from its tail.
 */
export class TranscriptContext {
  #file: TranscriptFile | null = null;
  #cursor: TranscriptCursor | null = null;
  #used: number | null = null;
  #model: string | null = null;

  /** The context as read so far, after one more bounded batch of the transcript. */
  read(file: TranscriptFile | null): ContextView | null {
    if (file !== this.#file) {
      this.close();
      this.#file = file;
      this.#cursor = file?.cursor({ tail: CONTEXT_TAIL_BYTES }, (lines, restarted) => this.#read(lines, restarted)) ?? null;
    }

    if (this.#cursor !== null) {
      file!.readBatch(this.#cursor);
    }

    return this.#used === null ? null : claudeContext(this.#used, this.#model);
  }

  close(): void {
    this.#cursor?.close();
    this.#cursor = null;
    this.#file = null;
    this.#used = null;
    this.#model = null;
  }

  #read(lines: readonly TranscriptLine[], restarted: boolean): void {
    if (restarted) {
      this.#used = null;
      this.#model = null;
    }

    for (const line of lines) {
      const found = contextOfLine(line);

      if (found !== null) {
        this.#used = found.used;
        this.#model = found.model ?? this.#model;
      }
    }
  }
}
