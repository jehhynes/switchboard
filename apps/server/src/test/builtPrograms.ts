import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { Attachment, HolderClient, parseHolderRecord, recordPath } from '@switchboard/holder';
import type { HolderRecord } from '@switchboard/holder';
import { withoutRealAgents } from './serverProcess.js';

/**
 * The Built holder tests (docs/testing.md), on a build folder that `folder` names once it is ready: apps/server's standalone
 * build, copied outside the checkout so no node_modules of the repository can be reached. Test folders
 * go under `scratch`. The tests take the native binary out of the folder's holder build, so give them a copy.
 */
export function describeBuiltPrograms(folder: () => string, scratch: () => string): void {
  const children: Array<{ child: ChildProcess; exited: Promise<unknown> }> = [];
  const holderDir = (): string => join(folder(), 'holder');

  afterEach(async () => {
    // After a turn of the event loop, by which a child that has exited has said so: only one still running is ended, through its ChildProcess.
    await new Promise((resolve) => setImmediate(resolve));

    for (const { child, exited } of children.splice(0)) {
      if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
        child.kill();
        await exited;
      }
    }
  });

  function run(file: string, args: string[], env: NodeJS.ProcessEnv = process.env): void {
    const child = spawn(process.execPath, [file, ...args], { stdio: 'ignore', windowsHide: true, env });

    children.push({ child, exited: new Promise((resolve) => child.once('exit', resolve)) });
  }

  async function until<T>(read: () => T | null, what: string): Promise<T> {
    for (const deadline = Date.now() + 10_000; Date.now() < deadline; await new Promise((resolve) => setTimeout(resolve, 50))) {
      const found = read();

      if (found !== null) {
        return found;
      }
    }

    throw new Error(`No ${what}.`);
  }

  function holderRecord(switchboardFolder: string): HolderRecord | null {
    return existsSync(recordPath(switchboardFolder)) ? parseHolderRecord(readFileSync(recordPath(switchboardFolder), 'utf8')) : null;
  }

  const program = {
    label: 'item',
    file: process.execPath,
    args: ['-e', "let last = ''; setInterval(() => { process.stdout._refreshSize?.(); const size = process.stdout.columns + 'x' + process.stdout.rows; if (size !== last) { last = size; process.stdout.write('pty ok ' + size + '\\n'); } }, 100)"],
    cwd: tmpdir(),
    env: { PATH: process.env['PATH'] ?? '', SystemRoot: process.env['SystemRoot'] ?? '' },
    cols: 90,
    rows: 20,
  };

  describe('the packaged terminal holder', () => {
    it('carries every file its manifest lists, with the build hash of their contents', () => {
      const manifest = JSON.parse(readFileSync(join(holderDir(), 'manifest.json'), 'utf8')) as { build: string; files: string[] };
      const hash = createHash('sha256');

      for (const file of manifest.files) {
        hash.update(file).update('\0').update(readFileSync(join(holderDir(), file))).update('\0');
      }

      expect(hash.digest('hex').slice(0, 16)).toBe(manifest.build);
      expect(manifest.files).toContain('holder.js');
      expect(manifest.files).toContain('node_modules/node-pty/package.json');
      expect(manifest.files).toContain('node_modules/node-pty/lib/index.js');
      expect(manifest.files.some((file) => file.endsWith('.node'))).toBe(true);
      expect(manifest.files.some((file) => file.endsWith('.test.js') || file.endsWith('.pdb'))).toBe(false);

      if (process.platform === 'win32') {
        expect(manifest.files).toContain('node_modules/node-pty/lib/worker/conoutSocketWorker.js');
        expect(manifest.files).toContain('node_modules/node-pty/lib/conpty_console_list_agent.js');
      }
    });

    it('spawns, resizes and kills a pseudo-terminal', async () => {
      const switchboardFolder = join(scratch(), 'switchboard-spawn');

      run(join(holderDir(), 'holder.js'), [`--switchboard-folder=${switchboardFolder}`, '--build=package-test']);

      const record = await until(() => holderRecord(switchboardFolder), 'holder record');
      const client = await HolderClient.connect({ port: record.port, token: record.token });
      const shows = async (text: string): Promise<void> => {
        for (const deadline = Date.now() + 10_000; !(await client.screen('s1')).head.includes(text); await new Promise((resolve) => setTimeout(resolve, 100))) {
          expect(Date.now()).toBeLessThan(deadline);
        }
      };

      await client.spawn({ session: 's1', ...program });
      await shows('pty ok 90x20');

      // Attaching at another size resizes the pseudo-terminal.
      const attachment = await Attachment.open({ port: record.port, token: record.token, session: 's1', cols: 132, rows: 40, onData: () => undefined });

      await shows('pty ok 132x40');
      attachment.close();
      expect(await client.kill('s1')).not.toBeUndefined();
      await client.shutdown();
      client.close();
    }, 30_000);

    it.runIf(process.platform === 'win32')('starts the server and the holder without the native binary, and fails only a spawn, with the reason', async () => {
      for (const folder of ['prebuilds/win32-x64', 'build/Release']) {
        rmSync(join(holderDir(), 'node_modules', 'node-pty', folder, 'conpty.node'), { force: true });
      }

      const home = join(scratch(), 'home-server');

      mkdirSync(home);
      // As the server spawn tests do: its own Claude and Codex configuration folders, and a PATH with no real Claude or Codex.
      run(join(folder(), 'server.js'), [`--home=${home}`, '--extension-port=0', '--page-port=0'], {
        ...withoutRealAgents(),
        CLAUDE_CONFIG_DIR: join(home, '.claude'),
        CODEX_HOME: join(home, '.codex'),
      });
      await until(() => (existsSync(join(home, '.switchboard', 'server.json')) ? true : null), 'server record');

      const holderFolder = join(scratch(), 'switchboard-native');

      run(join(holderDir(), 'holder.js'), [`--switchboard-folder=${holderFolder}`, '--build=package-test']);

      const record = await until(() => holderRecord(holderFolder), 'holder record');
      const client = await HolderClient.connect({ port: record.port, token: record.token });

      await expect(client.spawn({ session: 's1', ...program })).rejects.toThrow(/could not be started: .*conpty\.node/);
      expect(await client.list()).toEqual([]);
      await client.shutdown();
      client.close();
    }, 30_000);
  });

}
