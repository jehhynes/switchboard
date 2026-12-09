import { spawn } from 'node:child_process';
import { request } from 'node:http';
import type { IncomingHttpHeaders } from 'node:http';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { parseServerRecord } from '@switchboard/shared/folders/serverRecord';
import { serverBundlePath, serverLogPath, serverRecordPath, switchboardFolderOf } from '@switchboard/core/folders/paths';
import { HolderLink, buildOf } from '@switchboard/server';
import type { HolderConnection } from '@switchboard/server';
import { PROTOCOL, holderLockAddress, parseHolderRecord, recordPath } from '@switchboard/holder';
import { describeBuiltPrograms } from './builtPrograms.js';
import { homeLocks, withoutRealAgents } from './serverProcess.js';
import { endTestProcesses } from '../../../../tools/test-processes.mjs';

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

// After each test's own teardown, which ends the servers and holders it started. Each folder in `root` is a test's OS home folder or the
// Switchboard folder of a holder it started.
afterEach(() => endTestProcesses({ addresses: readdirSync(root).flatMap((name) => [...homeLocks(join(root, name)), holderLockAddress(join(root, name))]) }));

afterAll(() => {
  // Windows releases a loaded native module's file a moment after its process exits.
  rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
});

function run(args: string[], env: NodeJS.ProcessEnv = process.env): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const child = spawn(process.execPath, args, { windowsHide: true, env });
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

/** A request to a loopback server, with its status, headers and body as text. */
function fetchText(url: string, options: { method?: string; headers?: Record<string, string>; body?: string } = {}): Promise<{ status: number; headers: IncomingHttpHeaders; body: string }> {
  return new Promise((resolve, reject) => {
    const sent = request(url, { method: options.method ?? 'GET', headers: options.headers ?? {} }, (response) => {
      let body = '';

      response.setEncoding('utf8').on('data', (chunk: string) => (body += chunk));
      response.on('end', () => resolve({ status: response.statusCode!, headers: response.headers, body }));
    });

    sent.on('error', reject);
    sent.end(options.body);
  });
}

/** An event stream's first event's data, with the stream left open until `close`, as a page keeps its stream. */
function openStream(url: string, headers: Record<string, string>): Promise<{ first: string; close: () => void }> {
  return new Promise((resolve, reject) => {
    const sent = request(url, { headers }, (response) => {
      let body = '';

      response.setEncoding('utf8').on('data', (chunk: string) => {
        body += chunk;

        if (body.includes('\n\n')) {
          resolve({ first: /^data: (.*)$/m.exec(body)?.[1] ?? '', close: () => sent.destroy() });
        }
      });
    });

    sent.on('error', reject);
    sent.end();
  });
}

async function until(done: () => boolean): Promise<void> {
  for (const deadline = Date.now() + 10_000; !done() && Date.now() < deadline; await new Promise((resolve) => setTimeout(resolve, 50)));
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

    let started: HolderConnection | null = null;

    try {
      const found = await link.find(true);

      expect(found, log()).toHaveProperty('holder');

      const { holder } = found as { holder: HolderConnection };

      started = holder;
      expect(holder.welcome).toMatchObject({ protocol: PROTOCOL, build: manifestBuild(join(BUILD, 'holder')) });
      expect(holder.compatible).toBe(true);
      await holder.shutdown();
      expect(await exited(holder.welcome.pid)).toBe(true);
    } finally {
      // A holder that started but failed the test is asked to exit over the connection the test started it with, never ended by its id, so
      // it holds no file of the Switchboard folder when the Switchboard folder is removed.
      await started?.shutdown().catch(() => undefined);
      link.close();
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

describe('a fresh install', () => {
  it('starts in a new home: writes server.json and server.log, answers GET /server, serves the page through a web link, launches its holder in the Switchboard folder, stops on --stop and prints login entries that run server.js', async () => {
    const home = join(root, 'home-fresh');
    const folder = switchboardFolderOf(home);
    const work = join(home, 'work');
    // As the server spawn tests do: its own Claude and Codex configuration folders, and a PATH with no real Claude or Codex.
    const env = { ...withoutRealAgents(), CLAUDE_CONFIG_DIR: join(home, '.claude'), CODEX_HOME: join(home, '.codex') };
    const server = serverBundlePath(home);
    let holderPid: number | null = null;
    // The page's stream stays open until the server stops, so a needs-you alert from the failed start goes to it, never to a system notification.
    let stream: { first: string; close: () => void } | null = null;

    mkdirSync(work, { recursive: true });
    expect((await run([join(copy, 'server.js'), 'install', `--home=${home}`], env)).code).toBe(0);
    // Needs-you alerts go to the test's page, never to a system notification.
    writeFileSync(join(folder, 'settings.json'), JSON.stringify({ alerts: { surface: 'web' } }));

    try {
      const started = await run([server, 'start', `--home=${home}`, '--page-port=0', '--extension-port=0'], env);

      expect(started.code, started.stderr).toBe(0);
      expect(existsSync(serverLogPath(home))).toBe(true);

      const record = parseServerRecord(readFileSync(serverRecordPath(home), 'utf8'))!;
      const identity = await fetchText(`http://127.0.0.1:${record.port}/server`);

      expect(JSON.parse(identity.body)).toMatchObject({ server: 'switchboard', pid: record.pid });

      // The page, through a link server.js web prints: the link signs the browser in and the page loads.
      const web = await run([server, 'web', `--home=${home}`], env);
      const link = /http:\/\/127\.0\.0\.1:\d+\/page\?t=[0-9a-f]{64}/.exec(web.stdout)?.[0];

      expect(link, web.stdout + web.stderr).toBeDefined();

      const origin = new URL(link!).origin;
      const signedIn = await fetchText(link!);
      const cookie = String(signedIn.headers['set-cookie']?.[0] ?? '').split(';')[0]!;

      expect([signedIn.status, signedIn.headers.location]).toEqual([303, '/page/']);
      expect(await fetchText(`${origin}/page/`, { headers: { Cookie: cookie } })).toMatchObject({ status: 200, body: expect.stringContaining('<title>Switchboard</title>') });

      // A New session from the page launches the holder from the installed build, which takes only the Switchboard folder.
      stream = await openStream(`${origin}/v1/conversation/events?page=1`, { Cookie: cookie });
      const hello = JSON.parse(stream.first) as { key: string };
      const post = (path: string, body: object) => fetchText(`${origin}${path}`, { method: 'POST', headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' }, body: JSON.stringify({ pageKey: hello.key, ...body }) });

      expect((await post('/v1/conversation/page-focus', { focused: true, notify: true })).status).toBe(200);

      const made = await post('/v1/conversation/page-new-session', { opId: 'o1', folder: work, provider: 'claude', run: 'now' });

      expect(made.status, made.body).toBe(200);

      for (const deadline = Date.now() + 20_000; holderPid === null; await new Promise((resolve) => setTimeout(resolve, 100))) {
        const holder = existsSync(recordPath(folder)) ? parseHolderRecord(readFileSync(recordPath(folder), 'utf8')) : null;

        holderPid = holder !== null && alive(holder.pid) ? holder.pid : null;
        expect(Date.now(), readFileSync(serverLogPath(home), 'utf8').slice(-4000)).toBeLessThan(deadline);
      }

      expect(parseHolderRecord(readFileSync(recordPath(folder), 'utf8'))).toMatchObject({ build: manifestBuild(join(BUILD, 'holder')) });
      // The holder ends through the server, as the install sequence ends it, so it holds no file of the home when the test removes it.
      const holderStopped = await run([server, 'holder', 'stop', '--all', '--yes', `--home=${home}`], env);

      expect(holderStopped.code, holderStopped.stderr).toBe(0);
      await until(() => !alive(holderPid!));

      const stopped = await run([server, '--stop', `--home=${home}`], env);

      expect(stopped.code, stopped.stderr).toBe(0);
      expect(existsSync(join(folder, 'server-stopped.json'))).toBe(true);

      // A dry run reads the login entries and changes none.
      const entries = await run([server, 'autostart', 'on', '--dry-run', `--home=${home}`], env);
      const starts = entries.stdout.split('\n').filter((line) => line.includes(server));

      expect(entries.code, entries.stderr).toBe(0);
      expect(starts.length, entries.stdout).toBeGreaterThan(0);

      for (const line of starts) {
        expect(line).toContain(`--home=${home}`);
      }
    } finally {
      // After a failure, the holder and the server are asked to stop as the test asks them, never ended by an id.
      await run([server, 'holder', 'stop', '--all', '--yes', `--home=${home}`], env);
      await run([server, '--stop', `--home=${home}`], env);
      stream?.close();
    }
  }, 120_000);
});

describeBuiltPrograms(() => copy, () => root);
