/**
 * A session's context size as the server reads it (architecture.md § Context meter): `used` tokens in its latest request; `window` the model's
 * context window and `compactAt` the size at which it compacts by itself, each null when not known; `model` the model that answered, null when
 * not known.
 */
export interface ContextView {
  readonly used: number;
  readonly window: number | null;
  readonly compactAt: number | null;
  readonly model: string | null;
}

/** The latest request's tokens by kind (architecture.md § Context meter); together they make its size. Codex reports no cache write. */
export interface ContextParts {
  readonly cacheRead: number;
  readonly cacheWrite: number | null;
  readonly input: number;
  readonly output: number;
  /** Codex's reasoning tokens, part of `output`; null for Claude. */
  readonly reasoning: number | null;
}

/** A plan usage window: its length in minutes, null when not reported, the limit it belongs to when not the default, the share used and its reset. */
export interface UsageWindow {
  minutes: number | null;
  limit: string | null;
  usedPercent: number;
  resetsAt: number | null;
}

/**
 * The context meter's details as a provider reads them (architecture.md § Context meter): the model and effort, the latest request's tokens by
 * kind, the last compaction the server knows of and the plan usage windows. `windows` is null when Switchboard does not read plan usage and empty
 * when no usage windows have been reported; `usageNote` is what the details say under Usage limit while neither a window nor the limit shows, in
 * the provider's terms.
 */
export interface ProviderContextDetails {
  readonly provider: string;
  readonly model: string | null;
  readonly effort: string | null;
  readonly parts: ContextParts | null;
  readonly compacted: { readonly at: number; readonly trigger: 'auto' | 'manual' | null } | null;
  readonly windows: readonly Readonly<UsageWindow>[] | null;
  readonly usageNote: string;
}
