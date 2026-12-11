import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Exec, ExecResult } from '@volant/domain/contract/provider';
import { RemoteAccessReader } from '../remoteAccess.js';

const status = (state: string): string =>
  JSON.stringify({ BackendState: state, Self: { DNSName: 'pc.tail1234.ts.net.', UserID: 7 }, User: { '7': { LoginName: 'alex@example.com' } } });

const answer = (stdout: string): ExecResult => ({ code: 0, stdout, stderr: '', missing: false, timedOut: false });

/** A reader whose `tailscale status` answers each state of `states` in turn, the last one from then on. */
function rig(states: string[]) {
  let calls = 0;
  const exec: Exec = async () => answer(status(states[Math.min(calls++, states.length - 1)]!));
  const lines: string[] = [];
  const reader = new RemoteAccessReader({ exec, log: (line) => lines.push(line), retryMs: 1000 });
  const changed = vi.fn();

  reader.onChange(changed);
  return { reader, lines, changed, calls: () => calls };
}

const web = { allowedHosts: [], allowedLogins: [], tailscale: true };

describe('RemoteAccessReader', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('asks Tailscale again until it runs, as after a boot, then serves its name', async () => {
    vi.useFakeTimers();
    const r = rig(['NoState', 'Starting', 'Running']);

    r.reader.read(web);
    await vi.advanceTimersByTimeAsync(0);
    expect(r.reader.current()).toEqual({ hosts: [], logins: [] });
    expect(r.lines).toEqual(['page: Tailscale not used: Tailscale is not running (NoState); asking again every 1s']);

    await vi.advanceTimersByTimeAsync(1000);
    expect(r.reader.current().hosts).toEqual([]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(r.reader.current()).toEqual({ hosts: ['pc.tail1234.ts.net'], logins: ['alex@example.com'] });
    expect(r.lines).toHaveLength(2);
    expect(r.calls()).toBe(3);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(r.calls()).toBe(3);
    // Once for the read, once for the failure, once for the name; a failed retry changes nothing.
    expect(r.changed).toHaveBeenCalledTimes(3);
  });

  it('drops an answer that comes after the settings changed or the reader stopped, and asks no more', async () => {
    vi.useFakeTimers();

    for (const [state, end] of [['Running', 'change'], ['NoState', 'change'], ['Running', 'stop'], ['NoState', 'stop']] as const) {
      const pending: ((result: ExecResult) => void)[] = [];
      const exec: Exec = () => new Promise((done) => pending.push(done));
      const reader = new RemoteAccessReader({ exec, log: () => {}, retryMs: 1000 });
      const changed = vi.fn();

      reader.onChange(changed);
      reader.read(web);

      if (end === 'change') {
        reader.read({ ...web, tailscale: false });
      } else {
        reader.stop();
      }

      const before = changed.mock.calls.length;

      pending[0]!(answer(status(state)));
      await vi.advanceTimersByTimeAsync(5000);
      expect(reader.current()).toEqual({ hosts: [], logins: [] });
      expect(changed).toHaveBeenCalledTimes(before);
      expect(pending).toHaveLength(1);
    }
  });

  it('stops asking when Tailscale is turned off or the reader stops', async () => {
    vi.useFakeTimers();
    const off = rig(['NoState']);

    off.reader.read(web);
    await vi.advanceTimersByTimeAsync(0);
    off.reader.read({ ...web, tailscale: false });
    await vi.advanceTimersByTimeAsync(5000);
    expect(off.calls()).toBe(1);

    const stopped = rig(['NoState']);

    stopped.reader.read(web);
    await vi.advanceTimersByTimeAsync(0);
    stopped.reader.stop();
    await vi.advanceTimersByTimeAsync(5000);
    expect(stopped.calls()).toBe(1);
  });
});
