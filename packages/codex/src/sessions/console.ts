import { join } from 'node:path';
import type { LogLevel } from '@switchboard/domain/contract/log';
import type { Session } from '@switchboard/domain/model';
import { cliEnvironment, executableDirOnPath, executableFile } from '@switchboard/core/exec';
import { HolderError } from '@switchboard/holder';
import type { HolderLookup } from '@switchboard/holder';
import type { SessionLanesPort, SessionOperation } from '@switchboard/domain/contract/provider';
import { isThread } from '../view.js';

/** The size a Codex terminal starts at; the first console that types resizes it to its own. */
const COLS = 120;
const ROWS = 40;

export const NO_FIRST_TURN = "The console opens once the session has had its first message: Codex keeps no record of a thread before its first turn, so its terminal cannot join it yet.";

export interface CodexTerminalsDeps {
  /** The running holder; with `start`, one is started when none runs. */
  holder(start: boolean): Promise<HolderLookup>;
  session(id: string): Session | null;
  /** The label the holder lists the terminal under: the session's name and its thread, as a Code Mode session's name and Claude ID. */
  label(session: Session): string;
  /** The work item's key, `<source> <source key>`, which the holder lists with the terminal (`TerminalOwner`). */
  workItemKey(workItemId: number): string | null;
  /** Read at each start, so a change to `sessions.codexPath` applies to the next terminal. */
  codexPath(): string;
  codexHome: string;
  /** Variables for every Codex process besides `CODEX_HOME`. */
  env: Record<string, string>;
  /** Whether the thread has a turn, which a terminal needs to join it (mechanics M108). */
  hasTurns(session: Session): Promise<boolean>;
  /** The session's lane, which a start runs in after the operations admitted before it, such as a Stop, and which a Stop takes from it. */
  lanes: Pick<SessionLanesPort, 'terminal'>;
  log(line: string, level?: LogLevel): void;
  environment?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
}

/** The terminal holder's ID of a session's Codex terminal: its own, beside the session's, since the terminal is a second client of the thread. */
export function consoleTerminalId(sessionId: string): string {
  return `${sessionId}/console`;
}

/** The control socket of the daemon in a Codex home, as `codex resume --remote` names it. */
export function controlSocket(codexHome: string): string {
  return `unix://${join(codexHome, 'app-server-control', 'app-server-control.sock').replaceAll('\\', '/')}`;
}

/** Why a session can have no Codex terminal, or null: only a live app-server session with a thread can. */
export function noCodexTerminal(session: Session): string | null {
  if (!isThread(session) || session.nativeSessionId === null) {
    return 'This session has no Codex thread.';
  }

  return session.state === 'ended' || session.released || session.releasing ? 'The session has ended. Resume it to send a message.' : null;
}

/**
 * Codex's own terminal app held in the terminal holder for an app-server session (architecture.md § Codex runner), started the first time a
 * console asks for it and ended with the session: `codex resume --no-alt-screen --remote <control socket> <thread>`, a second client of the
 * thread the server drives, under a terminal ID of its own (`consoleTerminalId`), with the session as its owner and `console` as its role. A start
 * runs in the session's lane; the session's stop ends the terminal in its own place in the lane.
 */
export class CodexTerminals {
  /** Sessions whose terminal an end could not end, so it is ended again even when the session's row is gone, as after Delete. */
  readonly #unended = new Set<string>();
  /**
   * Sessions whose spawn answer was lost, so a terminal may start later, after an end found none; kept until an end kills a listed terminal or
   * a spawn is answered, so a late one is ended again.
   */
  readonly #unconfirmed = new Set<string>();

  constructor(private readonly deps: CodexTerminalsDeps) {}

  /**
   * Makes sure the holder holds a live terminal of the session, starting one when it holds none or only an exited one; rejects with why not. It
   * runs after a Stop, release or Delete admitted before it, which ends the session, and a Stop takes the lane from it, so it ends what it started.
   */
  ensure(sessionId: string): Promise<void> {
    let stopped = false;

    return this.deps.lanes.terminal(
      sessionId,
      (operation) => this.#ensure(sessionId, operation, () => stopped),
      (deadlineMs) => {
        throw new Error(`The terminal holder did not start the Codex terminal within ${deadlineMs / 1000} seconds; it may still start.`);
      },
      () => {
        stopped = true;
        throw new Error('The session was stopped.');
      },
    );
  }

  /** The sessions whose terminal an end could not end and none has ended since, or whose spawn answer was lost, so one may still run. */
  unended(): string[] {
    return [...new Set([...this.#unended, ...this.#unconfirmed])];
  }

  /**
   * Ends the session's terminal, if the holder holds one; a holder that is gone or does not hold it has nothing to end. With `launch`, only a
   * terminal started for that launch, so a late end leaves a later launch's terminal running. A stop of the session calls it in its own lane.
   */
  end(sessionId: string, launch?: string | null): Promise<void> {
    return this.#end(sessionId, launch ?? null);
  }

  /**
   * Ends the session's terminal as `end` does, in the session's lane, so it is ordered with a start asked for before or after it, and only the
   * terminal of the session's launch, only while the close holds the lane, so a close a Stop took the lane from never ends a later terminal.
   */
  close(sessionId: string): Promise<void> {
    return this.deps.lanes.terminal(
      sessionId,
      (operation) => this.#end(sessionId, this.deps.session(sessionId)?.launchId ?? null, operation),
      (deadlineMs) => {
        throw new Error(`The terminal holder did not end the Codex terminal within ${deadlineMs / 1000} seconds; it may still run.`);
      },
      () => undefined,
    );
  }

  async #ensure(sessionId: string, operation: SessionOperation, stopped: () => boolean): Promise<void> {
    const session = this.deps.session(sessionId);
    const why = session === null ? 'The session is gone.' : noCodexTerminal(session);

    if (why !== null) {
      throw new Error(why);
    }

    const found = await this.deps.holder(true);

    if (!('holder' in found)) {
      throw new Error('error' in found ? found.error : 'The terminal holder did not start.');
    }

    const terminal = consoleTerminalId(sessionId);

    if ((await found.holder.list()).some((entry) => entry.session === terminal && entry.exitedAt === null)) {
      return;
    }

    if (!(await this.deps.hasTurns(session!))) {
      throw new Error(NO_FIRST_TURN);
    }

    // Decided again at the spawn: a Stop may have taken the lane, or the session ended or resumed, during the reads above.
    const now = this.deps.session(sessionId);

    if (!operation.current() || now === null || noCodexTerminal(now) !== null || now.launchId !== session!.launchId) {
      throw new Error(now === null ? 'The session is gone.' : (noCodexTerminal(now) ?? 'The session changed; open the console again.'));
    }

    const codexPath = this.deps.codexPath();
    const env = cliEnvironment(this.deps.environment ?? process.env);

    const spawned = found.holder.spawn({
      session: terminal,
      label: this.deps.label(session!),
      owner: { session: sessionId, workItemId: session!.workItemId, key: this.deps.workItemKey(session!.workItemId), nativeSessionId: session!.nativeSessionId, role: 'console', ...(session!.launchId == null ? {} : { launch: session!.launchId }) },
      file: executableFile(codexPath, this.deps.platform),
      args: ['resume', '--no-alt-screen', '--remote', controlSocket(this.deps.codexHome), session!.nativeSessionId!],
      cwd: session!.cwd,
      env: { ...(env as Record<string, string>), ...this.deps.env, ...executableDirOnPath(codexPath, env, this.deps.platform), CODEX_HOME: this.deps.codexHome, TERM: 'xterm-256color' },
      cols: COLS,
      rows: ROWS,
    });

    try {
      await spawned;
      this.#unconfirmed.delete(sessionId);
    } catch (error) {
      if (error instanceof HolderError && !error.refused && !error.notSent) {
        this.#unconfirmed.add(sessionId);
        this.deps.log(`session ${sessionId}: the terminal holder did not confirm its Codex terminal's start, so it may run: ${error.message}`, 'warn');
      }

      throw error;
    }

    this.deps.log(`session ${sessionId}: started its Codex terminal in the terminal holder`);

    // An end that the session's state, or a Stop that took the lane, asked for while the spawn ran found no terminal, so this one is ended here.
    const after = this.deps.session(sessionId);

    if (stopped() || after === null || noCodexTerminal(after) !== null || after.launchId !== session!.launchId) {
      await this.#end(sessionId, session!.launchId ?? null);
      throw new Error(after === null ? 'The session is gone.' : stopped() ? 'The session was stopped.' : (noCodexTerminal(after) ?? 'The session was resumed; open the console again.'));
    }
  }

  async #end(sessionId: string, launch: string | null, operation?: SessionOperation): Promise<void> {
    const found = await this.deps.holder(false);

    if (!('holder' in found)) {
      if ('error' in found) {
        this.#unended.add(sessionId);
        this.deps.log(`session ${sessionId}: its Codex terminal may still run: ${found.error}`, 'warn');
      } else {
        this.#unended.delete(sessionId);
      }

      return;
    }

    const terminal = consoleTerminalId(sessionId);

    try {
      const live = (await found.holder.list()).some((entry) => entry.session === terminal && entry.exitedAt === null);

      if (live && operation?.current() !== false) {
        await found.holder.kill(terminal, launch ?? undefined);
        this.#unconfirmed.delete(sessionId);
        this.deps.log(`session ${sessionId}: ended its Codex terminal`);
      }

      this.#unended.delete(sessionId);
    } catch (error) {
      const message = (error as Error).message;

      if (message === `No session ${terminal} is held.` || message === `No session ${terminal} is held under launch ${launch}.`) {
        this.#unended.delete(sessionId);
      } else {
        this.#unended.add(sessionId);
        this.deps.log(`session ${sessionId}: ending its Codex terminal failed, so it may still run: ${message}`, 'warn');
      }
    }
  }
}
