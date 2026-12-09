import type { LogLevel } from '@switchboard/domain/contract/log';
import { STOP_WORK_MS } from './serve.js';

export interface CloseWhenQuietDeps {
  /** Settles once the running operations have ended. */
  quiet: Promise<void>;
  /** Closes what the operations used, once they ended or the wait ran out. */
  release(): Promise<void>;
  closeStore(): void;
  /** The operations still running. */
  busy(): readonly string[];
  log(line: string, level?: LogLevel): void;
}

/**
 * Closes the server once its running operations end, waiting `STOP_WORK_MS` at most (architecture.md § Server lifecycle): past that the stop goes
 * on, and the store stays open for what still runs and closes once it ends.
 */
export async function closeWhenQuiet({ quiet, release, closeStore, busy, log }: CloseWhenQuietDeps): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const late = await Promise.race([quiet.then(() => false), new Promise<boolean>((done) => (timer = setTimeout(() => done(true), STOP_WORK_MS)))]);

  clearTimeout(timer);
  await release();

  if (late) {
    log(`server: stopped after waiting ${STOP_WORK_MS / 1000} s; the store closes once this ends: ${busy().join('; ')}`, 'warn');
    void quiet.then(() => closeStore());
    return;
  }

  closeStore();
}
