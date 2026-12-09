import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { serverBundlePath, switchboardFolderOf } from '@switchboard/core/folders/paths';
import { recordPath } from '@switchboard/holder';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { lockAddress } from '../../lifecycle/processLock.js';
import { installRelease, isBuildFolder } from '../release.js';
import { tempHome } from '../../test/helpers.js';

const HOLDER_A = 'aaaaaaaaaaaaaaaa';
const HOLDER_B = 'bbbbbbbbbbbbbbbb';
const DIFF = 'dddddddddddddddd';

let root: string;
let remove: () => void;
let dist: string;
let home: string;

/** The parts a build writes, by name, each with its files' paths. */
const PARTS: Record<string, string[]> = {
  server: ['server.js'],
  holder: ['holder/holder.js', 'holder/manifest.json'],
  holderNative: ['holder/node_modules/node-pty/pty.node'],
  mermaid: ['mermaid/mermaid.min.js'],
  diffViewer: ['diff/manifest.json', 'diff/diff.js'],
  browserExtension: ['chrome/manifest.json'],
};

function put(file: string, text: string): void {
  mkdirSync(dirname(join(dist, file)), { recursive: true });
  writeFileSync(join(dist, file), text);
}

/** A build folder as apps/server/carried.cjs writes it, with a holder build and a server bundle of the given content. */
function build(holder: string, server: string): void {
  put('server.js', server);
  put('holder/holder.js', `holder ${holder}`);
  put('holder/node_modules/node-pty/pty.node', 'binary');
  put('holder/manifest.json', JSON.stringify({ build: holder, files: ['holder.js', 'node_modules/node-pty/pty.node'] }));
  put('mermaid/mermaid.min.js', 'mermaid');
  put('diff/diff.js', 'diff');
  put('diff/manifest.json', JSON.stringify({ build: DIFF, files: ['diff.js'] }));
  put('chrome/manifest.json', '{"manifest_version":3}');
  writeRelease(PARTS);
}

function writeRelease(parts: Record<string, string[]>): void {
  const sha256 = (file: string): string => createHash('sha256').update(readFileSync(join(dist, file))).digest('hex');

  writeFileSync(join(dist, 'release.json'), JSON.stringify({ parts: Object.fromEntries(Object.entries(parts).map(([name, files]) => [name, Object.fromEntries(files.map((file) => [file, sha256(file)]))])) }));
}

const web = (): string => join(switchboardFolderOf(home), 'web');
const current = (): unknown => JSON.parse(readFileSync(join(switchboardFolderOf(home), 'holder', 'current.json'), 'utf8'));

/** Asserts the Switchboard folder still holds the release installed by `build(HOLDER_A, 'server one')`, and no staged copy. */
function expectFirstRelease(): void {
  expect(readFileSync(serverBundlePath(home), 'utf8')).toBe('server one');
  expect(current()).toEqual({ build: HOLDER_A });
  expect(readdirSync(join(switchboardFolderOf(home), 'staging'))).toEqual([]);
}

beforeEach(() => {
  ({ home: root, remove } = tempHome());
  dist = join(root, 'install');
  home = join(root, 'user');
});

afterEach(() => {
  remove();
});

describe('installRelease', () => {
  it('installs every part, reports a server bundle it did not change, and switches to a new release', async () => {
    build(HOLDER_A, 'server one');

    expect(await installRelease(dist, home)).toEqual({ server: true });
    expect(readFileSync(serverBundlePath(home), 'utf8')).toBe('server one');
    expect(current()).toEqual({ build: HOLDER_A });
    expect(readFileSync(join(switchboardFolderOf(home), 'holder', HOLDER_A, 'node_modules', 'node-pty', 'pty.node'), 'utf8')).toBe('binary');
    expect(readFileSync(join(web(), 'mermaid.min.js'), 'utf8')).toBe('mermaid');
    expect(readFileSync(join(web(), 'diff', DIFF, 'diff.js'), 'utf8')).toBe('diff');
    expect(readFileSync(join(web(), 'chrome', 'manifest.json'), 'utf8')).toBe('{"manifest_version":3}');
    expect(readdirSync(join(switchboardFolderOf(home), 'staging'))).toEqual([]);

    expect(await installRelease(dist, home)).toEqual({ server: false });

    build(HOLDER_B, 'server two');
    expect(await installRelease(dist, home)).toEqual({ server: true });
    expect(readFileSync(serverBundlePath(home), 'utf8')).toBe('server two');
    expect(current()).toEqual({ build: HOLDER_B });
  });

  it("keeps a running holder's build folder when it switches to a new holder build", async () => {
    build(HOLDER_A, 'server one');
    await installRelease(dist, home);
    writeFileSync(recordPath(switchboardFolderOf(home)), JSON.stringify({ protocol: 1, build: HOLDER_A, port: 1234, token: 't', pid: process.pid, startedAt: '2026-01-01T00:00:00Z' }));

    build(HOLDER_B, 'server two');
    expect(await installRelease(dist, home)).toEqual({ server: true });
    expect(current()).toEqual({ build: HOLDER_B });
    expect(readFileSync(join(switchboardFolderOf(home), 'holder', HOLDER_A, 'holder.js'), 'utf8')).toBe(`holder ${HOLDER_A}`);
  });

  it.each(Object.keys(PARTS))('refuses a release without its %s part and leaves the installed release in place', async (part) => {
    build(HOLDER_A, 'server one');
    await installRelease(dist, home);
    build(HOLDER_B, 'server two');
    writeRelease(Object.fromEntries(Object.entries(PARTS).filter(([name]) => name !== part)));

    expect(await installRelease(dist, home)).toEqual({ error: expect.stringMatching(new RegExp(`^The release in .* does not carry .+\\.$`)) as unknown });
    expectFirstRelease();
    expect(existsSync(join(switchboardFolderOf(home), 'holder', HOLDER_B))).toBe(false);
  });

  it('refuses a release whose listed file is missing or changed, before it changes anything installed', async () => {
    build(HOLDER_A, 'server one');
    await installRelease(dist, home);
    build(HOLDER_B, 'server two');
    rmSync(join(dist, 'holder', 'node_modules', 'node-pty', 'pty.node'));

    expect(await installRelease(dist, home)).toEqual({ error: `The release in ${dist} is incomplete: holder/node_modules/node-pty/pty.node is missing or differs from release.json.` });
    expectFirstRelease();
    expect(existsSync(join(switchboardFolderOf(home), 'holder', HOLDER_B))).toBe(false);

    build(HOLDER_B, 'server two');
    writeFileSync(join(dist, 'diff', 'diff.js'), 'diff changed');

    expect(await installRelease(dist, home)).toEqual({ error: `The release in ${dist} is incomplete: diff/diff.js is missing or differs from release.json.` });
    expectFirstRelease();
    expect(readFileSync(join(web(), 'diff', DIFF, 'diff.js'), 'utf8')).toBe('diff');
  });

  it("refuses a release that lacks a file a part's own manifest names, or names a part with the wrong files", async () => {
    build(HOLDER_A, 'server one');
    await installRelease(dist, home);
    build(HOLDER_B, 'server two');
    put('diff/manifest.json', JSON.stringify({ build: 'eeeeeeeeeeeeeeee', files: ['diff.js', 'chunk.js'] }));
    writeRelease(PARTS);

    expect(await installRelease(dist, home)).toEqual({ error: `The release in ${dist} is incomplete: diff/chunk.js is missing or differs from release.json.` });
    expectFirstRelease();
    expect(existsSync(join(web(), 'diff', 'eeeeeeeeeeeeeeee'))).toBe(false);

    build(HOLDER_B, 'server two');
    writeRelease({ ...PARTS, holderNative: ['server.js'] });

    expect(await installRelease(dist, home)).toEqual({ error: `The release in ${dist} does not carry the terminal holder's native module.` });
    expectFirstRelease();
  });

  it('refuses a missing or invalid release manifest and a file outside the build folder', async () => {
    build(HOLDER_A, 'server one');
    writeFileSync(join(dist, 'release.json'), '{}');
    expect(await installRelease(dist, home)).toEqual({ error: `${join(dist, 'release.json')} lists no parts.` });

    rmSync(join(dist, 'release.json'));
    expect(await installRelease(dist, home)).toMatchObject({ error: expect.stringContaining(`${join(dist, 'release.json')} could not be read`) as unknown });

    writeRelease(PARTS);

    const release = JSON.parse(readFileSync(join(dist, 'release.json'), 'utf8')) as { parts: Record<string, Record<string, string>> };

    release.parts['mermaid'] = { '../outside.js': 'a'.repeat(64) };
    writeFileSync(join(dist, 'release.json'), JSON.stringify(release));
    expect(await installRelease(dist, home)).toEqual({ error: `${join(dist, 'release.json')} lists an invalid file for Mermaid: ../outside.js.` });
    expect(existsSync(serverBundlePath(home))).toBe(false);
  });

  it('leaves the installed server bundle when the holder build cannot be installed', async () => {
    build(HOLDER_A, 'server one');
    await installRelease(dist, home);
    build(HOLDER_B, 'server two');
    put('holder/manifest.json', JSON.stringify({ build: 'not a build', files: ['holder.js', 'node_modules/node-pty/pty.node'] }));
    writeRelease(PARTS);

    expect(await installRelease(dist, home)).toEqual({ error: `${join(dist, 'holder', 'manifest.json')} is missing or invalid.` });
    expectFirstRelease();
  });

  it('removes a staging folder an ended install left', async () => {
    build(HOLDER_A, 'server one');
    mkdirSync(join(switchboardFolderOf(home), 'staging', '999999999', 'holder'), { recursive: true });

    expect(await installRelease(dist, home)).toEqual({ server: true });
    expect(readdirSync(join(switchboardFolderOf(home), 'staging'))).toEqual([]);
  });
});

describe('one install at a time', () => {
  const refused = (): string => `Another install into ${switchboardFolderOf(home)} is running. Run this one again when it ends.`;

  it('refuses a second install started while one runs, leaving a server and holder from one release', async () => {
    const first = join(root, 'first');

    build(HOLDER_A, 'server one');
    cpSync(dist, first, { recursive: true });
    build(HOLDER_B, 'server two');

    const results = await Promise.all([installRelease(first, home), installRelease(dist, home)]);

    expect(results).toEqual([{ server: true }, { error: refused() }]);
    expectFirstRelease();
    expect(existsSync(join(switchboardFolderOf(home), 'holder', HOLDER_B))).toBe(false);

    // Once the first has ended, the lock is free.
    expect(await installRelease(dist, home)).toEqual({ server: true });
    expect(readFileSync(serverBundlePath(home), 'utf8')).toBe('server two');
    expect(current()).toEqual({ build: HOLDER_B });
  });

  it('locks with an address the system releases when its process ends', () => {
    expect(lockAddress('C:/h', 'release-install', 'win32')).toMatch(/^\\\\\.\\pipe\\switchboard-release-install-[0-9a-f]{16}$/);
    expect(lockAddress('/h', 'release-install', 'linux')).toMatch(/^\0switchboard-release-install-[0-9a-f]{16}$/);
    expect(lockAddress('/h', 'release-install', 'darwin')).toBe(join(resolve('/h'), 'release-install.lock'));
  });

  it('refuses while another process holds the lock, and installs once that process is killed', async () => {
    build(HOLDER_A, 'server one');
    mkdirSync(switchboardFolderOf(home), { recursive: true });

    // Hex-encoded, since Linux's abstract socket address starts with a NUL, which a command line cannot carry. On macOS the lock is a file
    // opened with O_EXLOCK (0x20).
    const address = Buffer.from(lockAddress(switchboardFolderOf(home), 'release-install')).toString('hex');
    const hold = process.platform === 'darwin'
      ? "const fs = require('node:fs'); fs.openSync(Buffer.from(process.argv[1], 'hex').toString(), fs.constants.O_RDWR | fs.constants.O_CREAT | 0x20); console.log('held'); setInterval(() => {}, 60_000)"
      : "require('node:net').createServer().listen(Buffer.from(process.argv[1], 'hex').toString(), () => console.log('held'))";
    const holder = spawn(process.execPath, ['-e', hold, address], { stdio: ['ignore', 'pipe', 'inherit'] });
    const exited = new Promise((done) => holder.on('exit', done));

    try {
      await new Promise<void>((done) => holder.stdout.once('data', () => done()));
      expect(await installRelease(dist, home)).toEqual({ error: refused() });
      expect(existsSync(serverBundlePath(home))).toBe(false);
    } finally {
      holder.kill('SIGKILL');
      await exited;
    }

    expect(await installRelease(dist, home)).toEqual({ server: true });
    expect(readFileSync(serverBundlePath(home), 'utf8')).toBe('server one');
  });
});

describe('isBuildFolder', () => {
  it('tells a build folder, with the server bundle and the release manifest, from another folder', () => {
    build(HOLDER_A, 'server one');

    expect(isBuildFolder(dist)).toBe(true);
    expect(isBuildFolder(join(dist, 'holder'))).toBe(false);
    rmSync(join(dist, 'release.json'));
    expect(isBuildFolder(dist)).toBe(false);
  });
});
