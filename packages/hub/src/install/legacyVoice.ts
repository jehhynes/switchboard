import { readFileSync, rmSync } from 'node:fs';
import { connect } from 'node:net';
import { join } from 'node:path';
import type { LogLevel } from '@switchboard/core';

/** The record a voice process of an earlier build wrote in the Switchboard home, before the hub's dictation was removed. */
export const LEGACY_VOICE_RECORD = 'voice.json';

/** How long the hub waits for an earlier build's voice process to answer and stop. */
export const LEGACY_VOICE_WAIT_MS = 3_000;

/** Whether a process with this ID runs. */
function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/**
 * Stops a voice process an earlier build left running, which could still be capturing the microphone, and removes its record. The process
 * proves it is the voice process by welcoming the record's token with the record's process ID; only then is it asked to shut down. A record
 * whose process is gone is removed. The operator's `voice` folder is left alone. Answers whether a process was stopped.
 */
export async function stopLegacyVoice(home: string, log: (line: string, level?: LogLevel) => void, waitMs = LEGACY_VOICE_WAIT_MS): Promise<boolean> {
  const path = join(home, LEGACY_VOICE_RECORD);
  let record: { pid: number; port: number; token: string };

  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>;

    if (!Number.isSafeInteger(raw['pid']) || !Number.isSafeInteger(raw['port']) || typeof raw['token'] !== 'string' || raw['token'] === '') {
      return false;
    }

    record = { pid: raw['pid'] as number, port: raw['port'] as number, token: raw['token'] };
  } catch {
    return false;
  }

  const stopped = await new Promise<boolean>((resolve) => {
    const socket = connect(record.port, '127.0.0.1');
    let buffer = '';
    let asked = false;
    const done = (result: boolean): void => {
      clearTimeout(timer);
      socket.destroy();
      resolve(result);
    };
    const timer = setTimeout(() => done(asked), waitMs);

    socket.on('connect', () => socket.write(`${JSON.stringify({ type: 'hello', token: record.token })}\n`));
    socket.on('error', () => done(asked));
    socket.on('close', () => done(asked));
    socket.on('data', (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      const line = buffer.split('\n')[0];

      if (asked || line === undefined || !buffer.includes('\n')) {
        return;
      }

      let welcome: { type?: unknown; pid?: unknown } | null = null;

      try {
        welcome = JSON.parse(line) as { type?: unknown; pid?: unknown };
      } catch {
        // Not the voice process.
      }

      if (welcome?.type !== 'welcome' || welcome.pid !== record.pid) {
        done(false);
        return;
      }

      asked = true;
      socket.end(`${JSON.stringify({ type: 'shutdown' })}\n`);
    });
  });

  if (stopped) {
    log(`voice: stopped the voice process ${record.pid} of an earlier build`);
  }

  if (stopped || !alive(record.pid)) {
    rmSync(path, { force: true });
  }

  return stopped;
}
