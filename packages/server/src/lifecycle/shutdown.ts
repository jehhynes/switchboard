import type { LogLevel } from '@volant/domain/contract/log';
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
 * Closes the server once its running operations end, waiting `STOP_WORK_MS` at most: past that the stop goes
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

/** Runs each close in order, each even when one before it fails; `failed` hears each failure. */
export async function closeEach(closes: ReadonlyArray<() => void | Promise<void>>, failed: (error: unknown) => void): Promise<void> {
  for (const close of closes) {
    try {
      await close();
    } catch (error) {
      failed(error);
    }
  }
}
