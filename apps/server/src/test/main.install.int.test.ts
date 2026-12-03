import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { serverBundlePath, switchboardFolderOf } from '@switchboard/core';
import { HolderLink, buildOf } from '@switchboard/server';
import type { HolderConnection } from '@switchboard/server';
import { PROTOCOL, parseHolderRecord, recordPath } from '@switchboard/holder';
import { describeBuiltPrograms } from './builtPrograms.js';

// apps/server's standalone build, which npm run build writes and npm run install-local installs, copied outside the checkout so no node_modules of
// the repository can be reached.
const BUILD = join(import.meta.dirname, '..', '..', 'dist', 'install');
let root: string;
let copy: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'server-install-'));
  copy = join(root, 'install');
  cpSync(BUILD, copy, { recursive: true });
}, 120_000);

afterAll(() => {
  // Windows releases a loaded native module's file a moment after its process exits.
  rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

function run(args: string[]): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const child = spawn(process.execPath, args, { windowsHide: true });
  let stdout = '';
  let stderr = '';

  child.stdout.setEncoding('utf8').on('data', (chunk: string) => (stdout += chunk));
  child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));

  return new Promise((resolve) => child.on('exit', (code) => resolve({ code, stdout, stderr })));
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

const manifestBuild =(dir: string): string => (JSON.parse(readFileSync(join(dir, 'manifest.json'), 'utf8')) as { build: string }).build;

describe('the standalone build (npm run install-local)', () => {
  it('runs in place, as npm run install-local runs it, although apps/server makes .js files modules', async () => {
    const usage = await run([join(BUILD, 'server.js'), 'install', '--now', `--home=${join(root, 'home-usage')}`]);

    expect(usage).toMatchObject({ code: 1, stdout: '', stderr: 'Usage: <build folder>/server.js install [--wait] [--home=<dir>]\n' });
  });
  it('installs every carried build into a new home with no server running', async () => {
    // Before any test below takes a native binary out of the copy.
    const home = join(root, 'home-install');

    mkdirSync(home);

    const installed = await run([join(copy, 'server.js'), 'install', '--wait', `--home=${home}`]);
    const web = join(switchboardFolderOf(home), 'web');

    expect(installed.stderr).toBe('');
    expect(installed.code).toBe(0);
    expect(installed.stdout).toBe(`Installed server build ${buildOf(join(BUILD, 'server.js'))} in ${serverBundlePath(home)}.\nConfig folder: ${switchboardFolderOf(home)}.\n`);
    expect(readFileSync(serverBundlePath(home)).equals(readFileSync(join(BUILD, 'server.js')))).toBe(true);

    for (const program of ['holder']) {
      const build = manifestBuild(join(BUILD, program));

      expect(JSON.parse(readFileSync(join(switchboardFolderOf(home), program, 'current.json'), 'utf8'))).toEqual({ build });
      expect(existsSync(join(switchboardFolderOf(home), program, build, `${program}.js`))).toBe(true);
    }

    expect(readFileSync(join(web, 'mermaid.min.js')).equals(readFileSync(join(BUILD, 'mermaid', 'mermaid.min.js')))).toBe(true);
    expect(existsSync(join(web, 'diff', manifestBuild(join(BUILD, 'diff')), 'manifest.json'))).toBe(true);
    expect(readFileSync(join(web, 'chrome', 'manifest.json'), 'utf8')).toBe(readFileSync(join(BUILD, 'chrome', 'manifest.json'), 'utf8'));

    // The installed copy is not a build folder.
    expect((await run([serverBundlePath(home), 'install', `--home=${home}`])).code).toBe(1);
  }, 60_000);
  it('starts the installed holder as the server does, which welcomes a connection with its build', async () => {
    const home = join(root, 'home-holder');

    mkdirSync(home);
    expect((await run([join(copy, 'server.js'), 'install', `--home=${home}`])).code).toBe(0);

    const holderFolder = switchboardFolderOf(home);
    const link = new HolderLink({ switchboardFolder: holderFolder, nodePath: () => process.execPath, log: () => undefined, now: Date.now, sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)) });
    const log = (): string => (existsSync(link.logPath) ? readFileSync(link.logPath, 'utf8') : '');
    const exited = async (pid: number): Promise<boolean> => {
      for (const deadline = Date.now() + 10_000; alive(pid); await new Promise((resolve) => setTimeout(resolve, 50))) {
        if (Date.now() > deadline) return false;
      }

      return true;
    };

    try {
      const found = await link.find(true);

      expect(found, log()).toHaveProperty('holder');

      const { holder } = found as { holder: HolderConnection };

      expect(holder.welcome).toMatchObject({ protocol: PROTOCOL, build: manifestBuild(join(BUILD, 'holder')) });
      expect(holder.compatible).toBe(true);
      await holder.shutdown();
      expect(await exited(holder.welcome.pid)).toBe(true);
    } finally {
      link.close();

      // A holder that started but failed the test is ended, so it holds no file of the Switchboard folder when the Switchboard folder is removed.
      const record = existsSync(recordPath(holderFolder)) ? parseHolderRecord(readFileSync(recordPath(holderFolder), 'utf8')) : null;

      if (record !== null && alive(record.pid)) {
        process.kill(record.pid);
        await exited(record.pid);
      }
    }
  }, 60_000);
  it("refuses a release without the holder's native module and leaves the installed release in place", async () => {
    const home = join(root, 'home-incomplete');
    const incomplete = join(root, 'incomplete');

    mkdirSync(home);
    expect((await run([join(copy, 'server.js'), 'install', `--home=${home}`])).code).toBe(0);

    // A newer server bundle, listed in the release manifest, in a build that lacks the native module.
    cpSync(BUILD, incomplete, { recursive: true });
    writeFileSync(join(incomplete, 'server.js'), `${readFileSync(join(incomplete, 'server.js'), 'utf8')}\n// newer\n`);

    const release = JSON.parse(readFileSync(join(incomplete, 'release.json'), 'utf8')) as { parts: Record<string, Record<string, string>> };

    release.parts['server'] = { 'server.js': createHash('sha256').update(readFileSync(join(incomplete, 'server.js'))).digest('hex') };
    writeFileSync(join(incomplete, 'release.json'), JSON.stringify(release));

    const binaries = Object.keys(release.parts['holderNative']!);

    expect(binaries.length).toBeGreaterThan(0);
    rmSync(join(incomplete, binaries[0]!));

    const installed = await run([join(incomplete, 'server.js'), 'install', `--home=${home}`]);

    expect(installed).toMatchObject({ code: 3, stdout: '' });
    expect(installed.stderr).toBe(`The release in ${incomplete} is incomplete: ${binaries[0]} is missing or differs from release.json.\nThe installed server bundle is unchanged.\n`);
    expect(readFileSync(serverBundlePath(home)).equals(readFileSync(join(BUILD, 'server.js')))).toBe(true);
    expect(readdirSync(join(switchboardFolderOf(home), 'holder')).filter((entry) => /^[0-9a-f]{16}$/.test(entry))).toEqual([manifestBuild(join(BUILD, 'holder'))]);
  }, 60_000);
  it('lets one of two installs started together run, leaving a server and holder from one release', async () => {
    const home = join(root, 'home-race');
    const first = join(root, 'race-first');
    const second = join(root, 'race-second');

    mkdirSync(home);
    cpSync(BUILD, first, { recursive: true });
    cpSync(BUILD, second, { recursive: true });

    // A second release, with its own server bundle and holder build.
    const secondHolder = manifestBuild(join(BUILD, 'holder')) === 'ffffffffffffffff' ? 'eeeeeeeeeeeeeeee' : 'ffffffffffffffff';
    const holderManifest = JSON.parse(readFileSync(join(second, 'holder', 'manifest.json'), 'utf8')) as { build: string; files: string[] };

    writeFileSync(join(second, 'server.js'), `${readFileSync(join(second, 'server.js'), 'utf8')}\n// second\n`);
    writeFileSync(join(second, 'holder', 'holder.js'), `${readFileSync(join(second, 'holder', 'holder.js'), 'utf8')}\n// second\n`);
    writeFileSync(join(second, 'holder', 'manifest.json'), JSON.stringify({ ...holderManifest, build: secondHolder }));

    const release = JSON.parse(readFileSync(join(second, 'release.json'), 'utf8')) as { parts: Record<string, Record<string, string>> };

    for (const part of Object.values(release.parts)) {
      for (const file of Object.keys(part)) {
        part[file] = createHash('sha256').update(readFileSync(join(second, file))).digest('hex');
      }
    }

    writeFileSync(join(second, 'release.json'), JSON.stringify(release));

    const results = await Promise.all([run([join(first, 'server.js'), 'install', `--home=${home}`]), run([join(second, 'server.js'), 'install', `--home=${home}`])]);

    for (const result of results) {
      if (result.code !== 0) {
        expect(result).toEqual({ code: 3, stdout: '', stderr: `Another install into ${switchboardFolderOf(home)} is running. Run this one again when it ends.\nThe installed server bundle is unchanged.\n` });
      }
    }

    expect(results.some((result) => result.code === 0)).toBe(true);

    const serverIsSecond = readFileSync(serverBundlePath(home)).equals(readFileSync(join(second, 'server.js')));

    expect(serverIsSecond || readFileSync(serverBundlePath(home)).equals(readFileSync(join(first, 'server.js')))).toBe(true);
    expect(JSON.parse(readFileSync(join(switchboardFolderOf(home), 'holder', 'current.json'), 'utf8'))).toEqual({ build: serverIsSecond ? secondHolder : manifestBuild(join(BUILD, 'holder')) });
  }, 60_000);
});

describeBuiltPrograms(() => copy, () => root);
