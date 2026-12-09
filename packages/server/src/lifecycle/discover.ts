import { readFileSync } from 'node:fs';
import { SERVER_NAME, parseServerIdentity, parseServerRecord } from '@switchboard/shared/folders/serverRecord';
import { serverRecordPath } from '@switchboard/core/folders/paths';
import type { ServerRecord } from '@switchboard/shared/folders/serverRecord';
import { call } from './http.js';

export function readServerRecord(home: string): ServerRecord | null {
  try {
    return parseServerRecord(readFileSync(serverRecordPath(home), 'utf8'));
  } catch {
    return null;
  }
}

/**
 * The recorded server, when it answers with the recorded token and pid within `timeoutMs`. A record can outlive its server, because a
 * forced exit on Windows skips cleanup (GC M25), so the record alone proves nothing.
 */
export async function findServer(home: string, timeoutMs = 1000): Promise<ServerRecord | null> {
  const record = readServerRecord(home);

  if (record === null) {
    return null;
  }

  const reply = await call(record.port, 'GET', '/status', record.token, timeoutMs);
  const identity = reply?.status === 200 ? parseServerIdentity(reply.body) : null;

  return identity?.server === SERVER_NAME && identity.pid === record.pid ? record : null;
}

/** The recorded server's pid while that process runs, or null. The pid can belong to another process after the server died. */
export function recordedServerPid(home: string): number | null {
  const pid = readServerRecord(home)?.pid;

  if (pid === undefined) {
    return null;
  }

  try {
    process.kill(pid, 0);
    return pid;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM' ? pid : null;
  }
}
