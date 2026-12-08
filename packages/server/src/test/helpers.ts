import { mkdtempSync, rmSync } from 'node:fs';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { SessionRunner } from '@switchboard/domain/contract/provider';
import type { Activity } from '../activity.js';

/** The built-in providers as the server registers them, with a stub mark. */
export const PROVIDERS = [
  { id: 'claude', label: 'Claude', icon: 'M0 0h24v24H0z' },
  { id: 'codex', label: 'Codex', icon: 'M0 0h24v24H0z' },
];

/** The built-in providers as the conversation service lists them: with who continues a session after a usage limit its CLI waits for. */
export const SERVICE_PROVIDERS = [
  { id: 'claude', label: 'Claude', limitContinues: 'Claude Code continues on its own' },
  { id: 'codex', label: 'Codex', limitContinues: null },
];

export const PROVIDER_LABELS: Record<string, string> = { claude: 'Claude', codex: 'Codex' };

export function tempHome(): { home: string; remove(): void } {
  const home = mkdtempSync(join(tmpdir(), 'switchboard-home-'));

  return { home, remove: () => rmSync(home, { recursive: true, force: true }) };
}

export async function until<T>(what: () => T | null | Promise<T | null>, within = 5000): Promise<T> {
  const deadline = Date.now() + within;

  for (;;) {
    const answer = await what();

    if (answer !== null) {
      return answer;
    }

    if (Date.now() > deadline) {
      throw new Error('condition not met in time');
    }

    await new Promise((done) => setTimeout(done, 20));
  }
}

/**
 * Opens an event stream on the control port with `headers`, calling `onEvent` with each named event and its data line; null when the server refuses it.
 * `onEnd` runs once when the server ends it.
 */
export function openStream(port: number, path: string, headers: Record<string, string>, onEvent?: (event: string, data: string) => void, onEnd?: () => void): Promise<{ close(): void } | null> {
  return new Promise((resolve) => {
    let closed = false;
    const outbound = request({ host: '127.0.0.1', port, method: 'GET', path, headers: { Host: `127.0.0.1:${port}`, ...headers } }, (response) => {
      if (response.statusCode !== 200) {
        response.resume();
        resolve(null);
        return;
      }

      let buffer = '';
      let ended = false;
      const end = (): void => {
        if (!ended && !closed) {
          ended = true;
          onEnd?.();
        }
      };

      response.setEncoding('utf8');
      response.on('data', (chunk: string) => {
        buffer += chunk;

        for (let at = buffer.indexOf('\n\n'); at !== -1; at = buffer.indexOf('\n\n')) {
          const frame = buffer.slice(0, at);
          const event = /^event: (.*)$/m.exec(frame)?.[1];
          const data = /^data: (.*)$/m.exec(frame)?.[1];

          buffer = buffer.slice(at + 2);

          if (event !== undefined && data !== undefined) {
            onEvent?.(event, data);
          }
        }
      });
      response.on('end', end);
      response.on('close', end);
      resolve({
        close: () => {
          closed = true;
          outbound.destroy();
        },
      });
    });

    outbound.on('error', () => resolve(null));
    outbound.end();
  });
}

/** What the activity names as running, from a pause ended at once. */
export function busyWith(activity: Activity): readonly string[] {
  const paused = activity.pause();

  paused.resume();

  return paused.busy;
}

/** A fake for the Codex app-server runner, whose starts give the session a thread at once, so no test starts a Codex daemon (PRD R107). */
export function appServerRunner(): SessionRunner {
  return {
    start: async (action) => ({ shortId: `${action.sessionId}-thread`, nativeSessionId: `${action.sessionId}-thread` }),
    observe: async (sessions) => ({ sessions: sessions.filter((session) => session.state !== 'ended').map((session) => ({ sessionId: session.id, state: 'running' as const, detail: null })) }),
    markers: () => new Map(),
    stop: async () => null,
    reconcile: async () => [],
    installHooks: async () => null,
  };
}
