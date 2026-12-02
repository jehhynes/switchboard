import type { MarkerReading, ObservedSession, Reconciled, Session, SessionRunner, SessionTarget, StartAction, StartResult, StopReason } from '@switchboard/core';
import { installCodexHooks } from '../hooks/install.js';
import type { CodexHookDeps } from '../hooks/install.js';

/** Why this runner refuses to start or stop a session: every Codex session runs on the app-server daemon (PRD R107). */
export const EXEC_RETIRED = 'Switchboard runs every Codex session on the Codex app-server; it no longer runs codex exec.';

/**
 * The Codex sessions an earlier hub ran as `codex exec` runs, which the hub ends at startup and shows read only (architecture.md § Codex
 * runner). It starts, follows and stops no session; its `installHooks` installs the Codex hooks.
 */
export class RetiredExecRunner implements SessionRunner {
  constructor(private readonly deps: CodexHookDeps) {}

  start(_action: StartAction): Promise<StartResult> {
    return Promise.resolve({ error: EXEC_RETIRED });
  }

  observe(_sessions: Session[]): Promise<{ sessions: ObservedSession[] }> {
    return Promise.resolve({ sessions: [] });
  }

  markers(_sessions: Session[]): Map<string, MarkerReading> {
    return new Map();
  }

  isBackground(_target: SessionTarget): Promise<boolean> {
    return Promise.resolve(false);
  }

  stop(_target: SessionTarget, _reason: StopReason): Promise<{ error: string } | null> {
    return Promise.resolve({ error: EXEC_RETIRED });
  }

  reconcile(sessions: Session[]): Promise<Reconciled[]> {
    return Promise.resolve(sessions.map((session) => ({ sessionId: session.id, failed: 'Switchboard stopped while the session was starting.' })));
  }

  /** Writes the hook script and Switchboard's entries in hooks.json, then has Codex trust them (`installCodexHooks`). */
  installHooks(): Promise<string | null> {
    return installCodexHooks(this.deps);
  }
}
