import { vi } from 'vitest';
import { Host } from '../host.js';
import type { HostOptions } from '../host.js';
import { FakePty } from './fakePty.js';

export interface TestHost {
  host: Host;
  port: number;
  ptys: FakePty[];
  killed: number[];
  shutdowns: number;
  live: number[];
}

export const TOKEN = 'a'.repeat(64);

export async function startHost(options: Partial<HostOptions> & { exitOnKill?: boolean } = {}): Promise<TestHost> {
  const state: TestHost = { host: null as unknown as Host, port: 0, ptys: [], killed: [], shutdowns: 0, live: [] };
  let nextPid = 1000;

  state.host = new Host({
    token: TOKEN,
    build: 'build-1',
    pid: 4242,
    spawnPty: (file, args, ptyOptions) => {
      if (file === 'missing') {
        throw new Error('File not found');
      }

      const pty = new FakePty(nextPid++, file, args, ptyOptions);

      state.ptys.push(pty);

      return pty;
    },
    killTree: (pid) => {
      state.killed.push(pid);

      if (options.exitOnKill !== false) {
        state.ptys.find((pty) => pty.pid === pid)?.exit(1);
      }

      return Promise.resolve(null);
    },
    onShutdown: () => state.shutdowns++,
    onLiveChange: (live) => state.live.push(live),
    ...options,
  });
  state.port = await state.host.listen();

  return state;
}

/** Waits until `check` passes, within the test's own 5-second timeout, for work the host does on its own sockets and timers. */
export const until = (check: () => unknown): Promise<unknown> => vi.waitFor(check, { timeout: 4_500, interval: 5 });
