import { oneOf } from './routes/schema.js';
import type { Schema } from './routes/schema.js';

/** How a session's agent is driven: its own terminal app in the terminal holder, or its structured protocol. */
export type SessionMode = 'terminal' | 'structured';
export const SESSION_MODES: readonly SessionMode[] = ['terminal', 'structured'];
export const sessionModeSchema: Schema<SessionMode> = oneOf<SessionMode>(...SESSION_MODES);
