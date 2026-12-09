import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { serverLogPath, switchboardFolderOf } from '@switchboard/core/folders/paths';
import { LOG_ROTATE_BYTES } from '@switchboard/core/log';
import { startDetached } from '../start.js';
import { startSuccessor } from '../restart.js';

let home: string;
afterEach(() => rmSync(home, { recursive: true, force: true, maxRetries: 5 }));

const until = async (check: () => boolean): Promise<void> => {
  for (const end = Date.now() + 10_000; !check(); ) {
    if (Date.now() > end) throw new Error('timed out');
    await new Promise((done) => setTimeout(done, 20));
  }
};

describe('server.log rotation when a server starts (architecture.md § Web page, Server log lines)', () => {
  it('rotates a full server.log to server.log.1 before server.js start appends the new server to it', async () => {
    home = mkdtempSync(join(tmpdir(), 'switchboard-start-'));
    mkdirSync(switchboardFolderOf(home), { recursive: true });
    const script = join(home, 'server.js');
    writeFileSync(script, "process.stdout.write('new server\\n');");
    writeFileSync(serverLogPath(home), 'o'.repeat(LOG_ROTATE_BYTES));

    // Without rotate, as when a server may still hold the lock, the full log stays where the running server writes.
    const kept = startDetached(process.execPath, script, home, []);
    await new Promise((done) => kept.once('exit', done));
    expect(existsSync(`${serverLogPath(home)}.1`)).toBe(false);
    writeFileSync(serverLogPath(home), 'o'.repeat(LOG_ROTATE_BYTES));

    const child = startDetached(process.execPath, script, home, [], { rotate: true });
    await new Promise((done) => child.once('exit', done));

    expect(readFileSync(serverLogPath(home), 'utf8')).toBe('new server\n');
    expect(readFileSync(`${serverLogPath(home)}.1`, 'utf8')).toHaveLength(LOG_ROTATE_BYTES);
  });

  it('rotates a full server.log before a restart starts the successor, and leaves a smaller one', async () => {
    home = mkdtempSync(join(tmpdir(), 'switchboard-start-'));
    mkdirSync(switchboardFolderOf(home), { recursive: true });
    const script = join(home, 'server.js');
    writeFileSync(script, "process.stdout.write('successor\\n'); process.exit(1);");
    writeFileSync(serverLogPath(home), 'o'.repeat(LOG_ROTATE_BYTES));

    expect(await startSuccessor({ execPath: process.execPath, bundle: script, args: [], env: process.env, logPath: serverLogPath(home), readyMs: 5_000 })).toMatchObject({ error: expect.stringContaining('exited') });
    await until(() => existsSync(serverLogPath(home)) && readFileSync(serverLogPath(home), 'utf8') === 'successor\n');
    expect(existsSync(`${serverLogPath(home)}.1`)).toBe(true);

    writeFileSync(serverLogPath(home), 'small\n');
    await startSuccessor({ execPath: process.execPath, bundle: script, args: [], env: process.env, logPath: serverLogPath(home), readyMs: 5_000 });
    expect(readFileSync(serverLogPath(home), 'utf8')).toBe('small\nsuccessor\n');
  });
});
