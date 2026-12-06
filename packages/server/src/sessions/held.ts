import type { SessionEntry } from '@switchboard/holder';

/**
 * A terminal the terminal holder lists, joined with the store by its owner data's session when the server reads it (architecture.md § Visibility of
 * held sessions).
 */
export interface HeldSession {
  /** The ID the holder holds the terminal under. */
  terminal: string;
  /** The Switchboard session the terminal belongs to, from its owner data; the terminal's own ID for one spawned without owner data. */
  session: string;
  /** The terminal's part in its session, from its owner data: `agent` for the session's own process, `console` for a client of it; null without owner data. */
  role: string | null;
  label: string;
  /** The session's work item, from the store, else from the holder's owner data. */
  workItemId: number | null;
  /** The work item's key, `<source> <source key>`, from the store, else from the holder's owner data. */
  key: string | null;
  /** The agent's own session ID, such as Claude's session ID or a Codex thread ID: the store's current one, else the holder's owner data's. */
  nativeSessionId: string | null;
  cwd: string;
  /** The session's state for an active session of the store, else the holder's own: `live` or `exited`. */
  state: string;
  /** The last input or output, or the start when there was none. */
  idleSince: number;
  memoryBytes: number | null;
  clients: number;
  exitedAt: number | null;
  exitCode: number | null;
  /** A live process no active session of the store holds. */
  orphan: boolean;
}

/** A restart of the terminal holder to the installed build, as the web page shows it (architecture.md § Restarting the holder). */
export type HolderRestartState =
  | { state: 'running'; at: number }
  | { state: 'done'; at: number; resumed: number; failed: { session: string; key: string | null; error: string }[]; error: string | null };

/** The connected holder's build against the installed one, and the last restart since the server started; `build` is null while none is connected. */
export interface HolderState {
  build: string | null;
  installed: string | null;
  /** From an older build, as `server.js holder list` marks it (`olderHolder`). */
  older: boolean;
  restart: HolderRestartState | null;
}

/** `3m`, `2h 5m`. */
export function idleText(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));

  return minutes < 60 ? `${minutes}m` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** A held session's columns as `server.js holder list` and the page's Held sessions show them (PRD R94). */
export function heldTexts(one: HeldSession, now: number): { item: string; nativeSessionId: string; idle: string; memory: string } {
  return {
    item: one.orphan && one.workItemId === null ? 'No work item' : (one.key ?? 'No work item'),
    nativeSessionId: one.nativeSessionId ?? '-',
    idle: one.exitedAt === null ? idleText(now - one.idleSince) : '-',
    memory: one.memoryBytes === null ? '-' : `${Math.round(one.memoryBytes / (1024 * 1024))} MB`,
  };
}

/** Whether a held terminal is a client of its session, such as Codex's Console terminal, which ends without the session, rather than its own process. */
export function isClientTerminal(one: Pick<HeldSession, 'role'>): boolean {
  return one.role !== null && one.role !== 'agent';
}

/** The Switchboard session a held terminal belongs to, from its owner data; null for one spawned without owner data, which belongs to none. */
export function ownerOf(one: Pick<HeldSession, 'session' | 'role'>): string | null {
  return one.role === null ? null : one.session;
}

/** The holder's own view of a terminal, without the store, as `server.js holder list` shows it while the server is down. */
export function heldFromHolder(entry: SessionEntry): HeldSession {
  return {
    terminal: entry.session,
    session: entry.owner?.session ?? entry.session,
    role: entry.owner?.role ?? null,
    label: entry.label,
    workItemId: entry.owner?.workItemId ?? null,
    key: entry.owner?.key ?? null,
    nativeSessionId: entry.owner?.nativeSessionId ?? null,
    cwd: entry.cwd,
    state: entry.exitedAt === null ? 'live' : 'exited',
    idleSince: Math.max(entry.startedAt, entry.lastInputAt ?? 0, entry.lastOutputAt ?? 0),
    memoryBytes: entry.memoryBytes,
    clients: entry.clients,
    exitedAt: entry.exitedAt,
    exitCode: entry.exitCode,
    orphan: false,
  };
}

/**
 * The held terminal `id` names: its holder ID, its Switchboard session ID, an agent session ID, current or one of `retired`, or its first 8
 * characters. Refuses an ID that names none, or a prefix that names several.
 */
export function findHeld<T extends Pick<HeldSession, 'terminal' | 'session' | 'nativeSessionId'>>(held: readonly T[], id: string, retired: (entry: T) => readonly string[] = () => []): T | { refused: string; status: 404 | 409 } {
  const ids = (entry: T) => [entry.terminal, entry.session, ...(entry.nativeSessionId === null ? [] : [entry.nativeSessionId]), ...retired(entry)];
  const exact = held.find((entry) => entry.terminal === id) ?? held.find((entry) => ids(entry).includes(id));

  if (exact !== undefined) {
    return exact;
  }

  const prefixed = id.length === 8 ? held.filter((entry) => ids(entry).some((one) => one !== entry.terminal && one !== entry.session && one.startsWith(id))) : [];

  if (prefixed.length === 1) {
    return prefixed[0]!;
  }

  if (prefixed.length > 1) {
    return { refused: `${id} matches more than one held session: ${prefixed.map((entry) => entry.terminal).join(', ')}.`, status: 409 };
  }

  return { refused: `No held session ${id}.`, status: 404 };
}
