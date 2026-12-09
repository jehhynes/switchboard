import type { ServerRecord } from '@switchboard/shared/folders/serverRecord';
import { call } from './http.js';
import { STOP_REQUESTS_MS, STOP_WORK_MS } from './serve.js';

/** How long `stopServer` waits for a server that agreed to stop to exit: its stop's waits for requests and for running work, and 5 s to close. */
export const STOP_EXIT_MS = STOP_REQUESTS_MS + STOP_WORK_MS + 5000;

export interface StopDeps {
  alive(pid: number): boolean;
  sleep(ms: number): Promise<void>;
  now(): number;
}

const stopDeps: StopDeps = {
  alive: (pid) => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === 'EPERM';
    }
  },
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now: Date.now,
};

/**
 * Asks a server to stop and waits for its process to exit. `refused` when it did not agree, `running` when it agreed but was still running
 * after `STOP_EXIT_MS`.
 */
export async function stopServer(record: ServerRecord, deps: StopDeps = stopDeps): Promise<'stopped' | 'refused' | 'running'> {
  if ((await call(record.port, 'POST', '/shutdown', record.token))?.status !== 200) {
    return 'refused';
  }

  for (const deadline = deps.now() + STOP_EXIT_MS; deps.alive(record.pid); await deps.sleep(50)) {
    if (deps.now() > deadline) {
      return 'running';
    }
  }

  return 'stopped';
}

/** Posts JSON to the server. Null when it does not answer in time; otherwise the status, the error the server gave if any, and the parsed body. */
export async function postToServer(record: ServerRecord, path: string, body: unknown, timeoutMs: number): Promise<{ status: number; error: string | null; body: unknown } | null> {
  const reply = await call(record.port, 'POST', path, record.token, timeoutMs, body);

  if (reply === null) {
    return null;
  }

  let parsed: unknown = null;

  try {
    parsed = JSON.parse(reply.body);
  } catch {
    return { status: reply.status, error: reply.status === 200 ? null : reply.body, body: null };
  }

  const error = (parsed as { error?: unknown } | null)?.error;

  return { status: reply.status, error: typeof error === 'string' ? error : null, body: parsed };
}
