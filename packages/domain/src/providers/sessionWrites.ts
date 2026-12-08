/** Why nothing more was written for an operation that no longer holds its session's lane. */
export const SUPERSEDED = 'The session was stopped or changed meanwhile, so nothing more was written to it.';

/** No key is written to a session while a key was typed in an attached terminal this recently. */
export const TYPING_PAUSE_MS = 1_500;

/** Thrown by a write to a held session when the holder refused it, so nothing of it reached the session. */
export class NotWritten extends Error {}
