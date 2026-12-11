import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { volantFolderOf } from '@volant/core/folders/paths';
import { FIRST_VERSION, holdServerLock, releaseServerLock, SCHEMA_VERSION } from '@volant/server';
import { describe, expect, it } from 'vitest';
import { home, useTestHome, start, record, recorded, status, until, stopAndWait } from './serverProcess.js';

useTestHome();

/** One whole server log line: its UTC timestamp, its level padded to five characters, and `text`. */
const stamped = (level: string, text: string): RegExp => new RegExp(`^\\d{4}-\\d\\d-\\d\\dT\\d\\d:\\d\\d:\\d\\d\\.\\d{3}Z ${level.padEnd(5)} ${text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\n$`);

describe('server entry point', () => {
  it('serves, refuses a second server, and stops on --stop', async () => {
    const first = start('--idle-ms=60000');
    const found = await recorded();

    expect(found.pid).toBe(first.child.pid);
    expect(found.configDir).toBe(resolve(home, '.volant'));
    expect(await status(found)).toBe(200);

    const second = await start().exited;

    expect(second.code).toBe(0);
    expect(second.stdout).toMatch(stamped('debug', `server: a second start found the server already running on port ${found.port}; it exited`));

    const stop = await start('--stop').exited;

    expect(stop.stdout).toBe('Stopped the server.\n');
    expect((await first.exited).code).toBe(0);
    expect(record()).toBeNull();
  });

  it('reports the server stopped on --stop only once its process has exited, after the request it was still answering', async () => {
    const first = start('--idle-ms=60000');
    const found = await recorded();
    // A request whose body never arrives in full: the stopping server waits up to 5 seconds for it before it exits.
    const pending = request({ host: '127.0.0.1', port: found.port, method: 'POST', path: '/report', headers: { Authorization: `Bearer ${found.token}`, 'Content-Type': 'application/json', 'Content-Length': '100' } });

    pending.on('error', () => undefined);
    await new Promise((resolve) => pending.once('socket', (socket) => socket.once('connect', resolve)));
    pending.write('{');

    const stop = start('--stop').exited;
    const exitedFirst = await Promise.race([first.exited.then(() => 'server'), stop.then(() => '--stop')]);

    expect(exitedFirst).toBe('server');
    expect((await stop).stdout).toBe('Stopped the server.\n');
    pending.destroy();
  });
  it('creates the --config folder, and records it', async () => {
    const configDir = join(home, 'repo', 'volant');
    const first = start('--idle-ms=60000', `--config=${configDir}`);
    const found = await recorded();

    expect(found.configDir).toBe(resolve(configDir));
    expect(existsSync(configDir)).toBe(true);
    expect(existsSync(join(configDir, 'playbooks'))).toBe(false);

    await stopAndWait();
    expect((await first.exited).code).toBe(0);
  });

  it('imports --config into config.json once, then serves the folder config.json names, and refuses a config.json it cannot use', async () => {
    const imported = join(home, 'imported');
    const first = start('--idle-ms=60000', `--config=${imported}`);

    expect((await recorded()).configDir).toBe(resolve(imported));
    expect(JSON.parse(readFileSync(join(volantFolderOf(home), 'config.json'), 'utf8'))).toEqual({ configDir: resolve(imported) });
    await stopAndWait();
    expect((await first.exited).code).toBe(0);

    const chosen = join(home, 'chosen');

    mkdirSync(chosen);
    expect(await start('config', 'set', 'configDir', chosen).exited).toMatchObject({ code: 0, stdout: `The config folder is now ${resolve(chosen)}.\nThe server reads it when it starts.\n` });
    expect(await start('config', 'get', 'configDir').exited).toMatchObject({ code: 0, stdout: `${resolve(chosen)}\n` });

    // A stale --config, such as an older login entry's, does not move the server off the folder config.json names.
    const second = start('--idle-ms=60000', `--config=${imported}`);

    expect((await recorded()).configDir).toBe(resolve(chosen));
    await stopAndWait();
    expect((await second.exited).code).toBe(0);
    await until(() => (record() === null ? true : null));

    writeFileSync(join(volantFolderOf(home), 'config.json'), '{');

    const refused = await start('--idle-ms=60000').exited;

    expect(refused.code).toBe(1);
    expect(refused.stderr).toMatch(stamped('error', `server: did not start: ${join(volantFolderOf(home), 'config.json')} is not valid JSON; fix it, or run server.js config set configDir <folder>`));
    expect(record()).toBeNull();
  }, 60_000);

  it.each([
    // Older than the first migration this build carries, and newer than the build.
    [FIRST_VERSION - 1, `Install the build tagged last-migrations (git checkout last-migrations, then npm run install-local) and start it (server.js start), which migrates the database to version ${FIRST_VERSION}, then install this build.`],
    [SCHEMA_VERSION + 1, 'A newer build wrote it: install that build or a newer one.'],
  ])('does not start on a database at schema version %i, saying how to reach this build\'s version, without a stack', async (version, how) => {
    mkdirSync(volantFolderOf(home), { recursive: true });

    const db = new DatabaseSync(join(volantFolderOf(home), 'volant.db'));

    db.exec(`CREATE TABLE notes (text TEXT); PRAGMA user_version = ${version}`);
    db.close();

    const refused = await start('--idle-ms=60000').exited;

    expect(refused.code).toBe(1);
    expect(refused.stderr).toMatch(stamped('error', `server: did not start: The database is schema version ${version}, and this build needs version ${SCHEMA_VERSION}. ${how} Keep volant.db: it holds every work item.`));
    expect(record()).toBeNull();
  }, 60_000);

  it('reports when there is no server to stop', async () => {
    const stop = await start('--stop').exited;

    expect(stop.code).toBe(0);
    expect(stop.stdout).toBe('No server is running for this Volant Code folder.\n');
  });

  it('exits 1 when another process holds the lock and no server answers', async () => {
    mkdirSync(volantFolderOf(home), { recursive: true });

    const lock = await holdServerLock(home);

    try {
      // A short wait for a server to answer, in place of the 5 seconds a start waits.
      const refused = await start('--wait-ms=200').exited;

      expect(refused.code).toBe(1);
      expect(refused.stderr).toMatch(stamped('warn', "server: did not start: another process holds the server's lock but does not answer. It usually clears when that process exits; if it repeats, the lines above say which server holds it."));
      expect(record()).toBeNull();
    } finally {
      await releaseServerLock(lock!);
    }
  });

  it('records reports through the running server, with exit codes for usage, refusal and no server', async () => {
    const usage = await start('report', 'stage', 's1').exited;

    expect(usage.code).toBe(1);
    expect(usage.stderr).toContain('report stage <sessionId> <headline>');

    const noServer = await start('report', 'stage', 's1', 'Planning').exited;

    expect(noServer).toMatchObject({ code: 2, stderr: 'The Volant Code server is not running, so the report was not recorded.\n' });

    const server = start('--idle-ms=60000');
    await recorded();

    const refused = await start('report', 'stage', 's1', 'Planning').exited;

    expect(refused).toMatchObject({ code: 3, stderr: 'Refused: Unknown session s1.\n' });
    expect(JSON.parse(readFileSync(join(home, '.claude', 'settings.json'), 'utf8')).hooks.Stop).toHaveLength(1);
    expect(JSON.parse(readFileSync(join(home, '.codex', 'hooks.json'), 'utf8')).hooks.SessionStart).toHaveLength(1);

    await stopAndWait();
    expect((await server.exited).code).toBe(0);
  });

  it('prints a web page link, pairs, lists and signs browsers out through the server, with exit codes for usage, refusals and no server', async () => {
    const usage = 'Usage: server.js web [pair | devices | revoke [<device ID>]]\n';

    expect(await start('web', 'now').exited).toMatchObject({ code: 1, stderr: usage });
    expect(await start('web', 'pair', 'now').exited).toMatchObject({ code: 1, stderr: usage });
    expect(await start('web', 'revoke', 'a', 'b').exited).toMatchObject({ code: 1, stderr: usage });
    expect((await start('web').exited).code).toBe(2);
    expect((await start('web', 'revoke').exited).code).toBe(2);
    expect(await start('--page-port=soon').exited).toMatchObject({ code: 1, stderr: '--page-port takes a port number, not "soon".\n' });

    const server = start('--idle-ms=60000');
    const found = await recorded();
    const link = await start('web').exited;

    expect(link.code).toBe(0);
    expect(link.stdout).toMatch(new RegExp(`http://127\\.0\\.0\\.1:${found.port}/page\\?t=[0-9a-f]{64}`));
    expect(await start('web', 'revoke').exited).toMatchObject({ code: 0, stdout: 'Signed out every browser (0 sign-ins). Open a new link to use the web page again.\n' });
    expect(await start('web', 'devices').exited).toMatchObject({ code: 0, stdout: 'No device is signed in.\n' });
    // No remote host is set, so there is nothing to pair through.
    expect(await start('web', 'pair').exited).toMatchObject({ code: 3, stderr: expect.stringContaining('Refused: Pairing a device needs remote access') });
    expect(await start('web', 'revoke', 'abcdef12').exited).toMatchObject({ code: 3, stderr: 'Refused: No device has the ID abcdef12.\n' });
    expect(await start('web', 'revoke', 'nope').exited).toMatchObject({ code: 3, stderr: 'Refused: Expected {id}, a device ID of 8 hex characters.\n' });

    await stopAndWait();
    expect((await server.exited).code).toBe(0);
  });

  it('takes --idle-release-ms as a whole number of milliseconds and refuses anything else', async () => {
    expect(await start('--idle-release-ms=soon').exited).toMatchObject({ code: 1, stderr: '--idle-release-ms takes a whole number of milliseconds above 0, not "soon".\n' });

    const server = start('--idle-ms=60000', '--idle-release-ms=45000');

    await recorded();
    await stopAndWait();
    expect(await server.exited).toMatchObject({ code: 0, stdout: expect.stringContaining('Idle timeout: 45000 ms') });
  });

  it('exits after the idle time with no client and removes its record', async () => {
    const server = start('--idle-ms=200');

    await recorded();

    expect((await server.exited).code).toBe(0);
    expect(record()).toBeNull();
  });
});
