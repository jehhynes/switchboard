import { describe, expect, it, vi } from 'vitest';
import { stopServer } from '../client.js';
import { listenHttp } from '../../routes/http.js';

const identity = { server: 'switchboard', protocol: 1, version: '0.1.0', pid: 99 };

function recordFor(port: number, token: string) {
  return { protocol: 1, version: '', build: 'b1', configDir: 'C:/cfg', execPath: '', port, token, pid: 99, startedAt: '' };
}

describe('stopServer', () => {
  it('is false with the wrong token and true when the server agrees', async () => {
    const onShutdown = vi.fn();
    const http = await listenHttp({ identity, onShutdown });

    try {
      expect(await stopServer(recordFor(http.port, 'wrong'))).toBe(false);
      expect(onShutdown).not.toHaveBeenCalled();
      expect(await stopServer(recordFor(http.port, http.token))).toBe(true);
      expect(onShutdown).toHaveBeenCalledTimes(1);
    } finally {
      await http.close();
    }
  });
});
