import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import type { Server, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { LEGACY_VOICE_RECORD, stopLegacyVoice } from '../src/legacyVoice.js';

let home: string;
let server: Server | null = null;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'legacy-voice-'));
});

afterEach(async () => {
  await new Promise<void>((done) => (server === null ? done() : server.close(() => done())));
  server = null;
  rmSync(home, { recursive: true, force: true });
});

/** A listener that answers a hello carrying `token` with a welcome naming `pid`, as an earlier build's voice process did, and records what it got. */
async function fakeVoice(token: string, pid: number): Promise<{ port: number; got: string[] }> {
  const got: string[] = [];

  server = createServer((socket: Socket) => {
    let buffer = '';

    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');

      while (buffer.includes('\n')) {
        const line = buffer.slice(0, buffer.indexOf('\n'));

        buffer = buffer.slice(buffer.indexOf('\n') + 1);
        got.push(line);
        const message = JSON.parse(line) as { type: string; token?: string };

        if (message.type === 'hello') {
          socket.write(message.token === token ? `${JSON.stringify({ type: 'welcome', protocol: 2, build: 'old', pid, features: [] })}\n` : `${JSON.stringify({ type: 'error', message: 'The token is wrong.' })}\n`);
        }
      }
    });
  });
  await new Promise<void>((done) => server!.listen(0, '127.0.0.1', done));

  return { port: (server!.address() as { port: number }).port, got };
}

const record = (port: number, pid: number, token = 't0k') => writeFileSync(join(home, LEGACY_VOICE_RECORD), JSON.stringify({ protocol: 2, build: 'old', port, token, pid, startedAt: 'x' }));

describe('stopLegacyVoice', () => {
  it('StopLegacyVoice_RunningVoiceProcess_ShutsItDownRemovesRecordAndLogsOnce', async () => {
    const voice = await fakeVoice('t0k', process.pid);
    const logs: string[] = [];

    record(voice.port, process.pid);
    writeFileSync(join(home, 'keep.txt'), 'x');

    expect(await stopLegacyVoice(home, (line) => logs.push(line))).toBe(true);
    await expect.poll(() => voice.got.map((line) => JSON.parse(line).type)).toEqual(['hello', 'shutdown']);
    expect(existsSync(join(home, LEGACY_VOICE_RECORD))).toBe(false);
    expect(existsSync(join(home, 'keep.txt'))).toBe(true);
    expect(logs).toEqual([`voice: stopped the voice process ${process.pid} of an earlier build`]);
  });

  it('StopLegacyVoice_ListenerNotTheRecordsProcess_AsksNothingAndKeepsRecord', async () => {
    // The port answers, but with another process ID, as when another program took the port, or refuses the token.
    const other = await fakeVoice('t0k', process.pid + 1);
    const logs: string[] = [];

    record(other.port, process.pid);
    expect(await stopLegacyVoice(home, (line) => logs.push(line))).toBe(false);
    record(other.port, process.pid, 'wrong');
    expect(await stopLegacyVoice(home, (line) => logs.push(line))).toBe(false);
    expect(other.got.map((line) => JSON.parse(line).type)).toEqual(['hello', 'hello']);
    // The record's process (this test's) still runs, so its record stays.
    expect(existsSync(join(home, LEGACY_VOICE_RECORD))).toBe(true);
    expect(logs).toEqual([]);
  });

  it('StopLegacyVoice_GoneOrMissingRecord_RemovesStaleRecordOnly', async () => {
    const free = await fakeVoice('t0k', 1);
    const port = free.port;

    await new Promise<void>((done) => server!.close(() => done()));
    server = null;
    // A process ID no process has.
    record(port, 0x7ffffff0);
    expect(await stopLegacyVoice(home, () => undefined, 500)).toBe(false);
    expect(existsSync(join(home, LEGACY_VOICE_RECORD))).toBe(false);

    expect(await stopLegacyVoice(home, () => undefined, 500)).toBe(false);
    writeFileSync(join(home, LEGACY_VOICE_RECORD), '{"pid":"x"}');
    expect(await stopLegacyVoice(home, () => undefined, 500)).toBe(false);
    expect(existsSync(join(home, LEGACY_VOICE_RECORD))).toBe(true);
  });
});
