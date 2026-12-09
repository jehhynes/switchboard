import type { RefusalCode } from '@switchboard/shared/routes/route';

/** Why a command was not done: its text, or its text with its refusal's code; null when it was done. */
export type Why = string | { error: string; code: RefusalCode } | null;

/** The 404 of an artifact route, for any name it does not serve, so a refusal tells nothing of why. */
export const NO_ARTIFACT = { status: 404, body: { error: 'No such artifact here.' } } as const;
