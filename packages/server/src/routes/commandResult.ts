import type { RefusalCode } from '@switchboard/core/route';

/** Why a command was not done: its text, or its text with its refusal's code; null when it was done. */
export type Why = string | { error: string; code: RefusalCode } | null;
