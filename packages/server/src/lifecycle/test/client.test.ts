import { describe, expect, it, vi } from 'vitest';
import { STOP_EXIT_MS, stopServer } from '../client.js';
import { listenHttp } from '../../routes/http.js';

const identity = { server: 'switchboard', protocol: 1, version: '0.1.0', pid: 99 };

function recordFor(port: number, token: string) {
  return { protocol: 1, version: '', build: 'b1', configDir: 'C:/cfg', execPath: '', port, token, pid: 99, startedAt: '' };
}

describe('stopServer', () => {
  it('is refused with the wrong token, and stopped once the server agrees and its process has exited', async () => {
    const onShutdown = vi.fn();
    const http = await listenHttp({ identity, onShutdown });
    let checks = 0;
    // The server's process exits on the third look.
    const deps = { alive: () => ++checks < 3, sleep: async () => {}, now: () => 0 };

    try {
      expect(await stopServer(recordFor(http.port, 'wrong'), deps)).toBe('refused');
      expect(onShutdown).not.toHaveBeenCalled();
      expect(checks).toBe(0);
      expect(await stopServer(recordFor(http.port, http.token), deps)).toBe('stopped');
      expect(onShutdown).toHaveBeenCalledTimes(1);
      expect(checks).toBe(3);
    } finally {
      await http.close();
    }
  });

  it('answers running when the server agreed but its process is still running after the wait', async () => {
    const http = await listenHttp({ identity, onShutdown: () => undefined });
    let clock = 0;
    const deps = { alive: () => true, sleep: async (ms: number) => void (clock += ms), now: () => clock };

    try {
      expect(await stopServer(recordFor(http.port, http.token), deps)).toBe('running');
      expect(clock).toBeGreaterThan(STOP_EXIT_MS);
    } finally {
      await http.close();
    }
  });
});
