import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { currentHolderBuild, installHolder, reserveHolderBuild } from '../holderInstall.js';
import { lockAddress } from '../../lifecycle/processLock.js';

const temps: string[] = [];

afterEach(() => {
  for (const dir of temps.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function temp(): string {
  const dir = mkdtempSync(join(tmpdir(), 'holder-install-'));

  temps.push(dir);

  return dir;
}

/** A built holder folder with the given build and holder.js text. */
function carried(build: string, text = 'holder'): string {
  const dir = temp();

  mkdirSync(join(dir, 'node_modules', 'node-pty'), { recursive: true });
  writeFileSync(join(dir, 'holder.js'), text);
  writeFileSync(join(dir, 'node_modules', 'node-pty', 'package.json'), '{}');
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ build, files: ['holder.js', 'node_modules/node-pty/package.json'] }));

  return dir;
}

const BUILD_A = 'aaaaaaaaaaaaaaaa';
const BUILD_B = 'bbbbbbbbbbbbbbbb';

describe('removing old holder builds', () => {
  it('removes only old build folders and the copies an install left, keeping every other entry', async () => {
    const switchboardFolder = temp();
    const holder = join(switchboardFolder, 'holder');
    const old = 'cccccccccccccccc';
    const kept = ['notes.txt', 'DDDDDDDDDDDDDDDD/notes.txt', 'cccccccccccccccc-backup/notes.txt', 'cccccccccccccccc.123.old/notes.txt', 'cccccccccccccccc.123.456.tmp/notes.txt'];

    for (const file of [...kept, `${old}/holder.js`, `${old}.123.tmp/holder.js`, `${old}.123.456.old/holder.js`]) {
      mkdirSync(join(holder, file, '..'), { recursive: true });
      writeFileSync(join(holder, file), file);
    }

    expect(await installHolder(carried(BUILD_A), switchboardFolder, () => false, () => Date.now() + 3_600_000)).toEqual({ build: BUILD_A });

    for (const file of kept) {
      expect(readFileSync(join(holder, file), 'utf8')).toBe(file);
    }

    expect(existsSync(join(holder, old))).toBe(false);
    expect(existsSync(join(holder, `${old}.123.tmp`))).toBe(false);
    expect(existsSync(join(holder, `${old}.123.456.old`))).toBe(false);
    expect(readFileSync(join(holder, BUILD_A, 'holder.js'), 'utf8')).toBe('holder');
    expect(lockAddress('C:/h', 'holder-install', 'win32')).toMatch(/^\\\\\.\\pipe\\switchboard-holder-install-[0-9a-f]{16}$/);
  });
});

describe('installHolder', () => {
  it('copies the build into its own folder and names it current', async () => {
    const switchboardFolder = temp();

    expect(await installHolder(carried(BUILD_A), switchboardFolder)).toEqual({ build: BUILD_A });
    expect(readFileSync(join(switchboardFolder, 'holder', BUILD_A, 'holder.js'), 'utf8')).toBe('holder');
    expect(existsSync(join(switchboardFolder, 'holder', BUILD_A, 'node_modules', 'node-pty', 'package.json'))).toBe(true);
    expect(currentHolderBuild(switchboardFolder)).toBe(BUILD_A);
  });

  it('leaves an installed build as it is', async () => {
    const switchboardFolder = temp();

    await installHolder(carried(BUILD_A, 'first'), switchboardFolder);
    await installHolder(carried(BUILD_A, 'second'), switchboardFolder);
    expect(readFileSync(join(switchboardFolder, 'holder', BUILD_A, 'holder.js'), 'utf8')).toBe('first');
  });

  it('removes other builds, except the build of a holder that still runs', async () => {
    const switchboardFolder = temp();
    const old = 'cccccccccccccccc';

    await installHolder(carried(old), switchboardFolder);
    await installHolder(carried(BUILD_A), switchboardFolder);
    writeFileSync(join(switchboardFolder, 'holder.json'), JSON.stringify({ protocol: 1, build: BUILD_A, port: 5000, token: 't', pid: 4242, startedAt: 'x' }));
    expect(await installHolder(carried(BUILD_B), switchboardFolder, (pid) => pid === 4242)).toEqual({ build: BUILD_B });
    expect(existsSync(join(switchboardFolder, 'holder', old))).toBe(false);
    expect(existsSync(join(switchboardFolder, 'holder', BUILD_A, 'holder.js'))).toBe(true);
    expect(currentHolderBuild(switchboardFolder)).toBe(BUILD_B);
    await installHolder(carried(BUILD_B), switchboardFolder, () => false);
    expect(existsSync(join(switchboardFolder, 'holder', BUILD_A))).toBe(false);
  });

  it('leaves files and folders that are not builds', async () => {
    const switchboardFolder = temp();

    mkdirSync(join(switchboardFolder, 'holder', 'other'), { recursive: true });
    writeFileSync(join(switchboardFolder, 'holder', 'other', 'keep.txt'), 'keep');
    writeFileSync(join(switchboardFolder, 'holder', 'notes.json'), '{}');
    expect(await installHolder(carried(BUILD_A), switchboardFolder, () => false, () => Date.now() + 3_600_000)).toEqual({ build: BUILD_A });
    expect(readFileSync(join(switchboardFolder, 'holder', 'other', 'keep.txt'), 'utf8')).toBe('keep');
    expect(existsSync(join(switchboardFolder, 'holder', 'notes.json'))).toBe(true);
  });

  it('keeps a build a server reserved in the last 10 minutes, and removes it once the reservation is older', async () => {
    const switchboardFolder = temp();
    const old = 'cccccccccccccccc';

    await installHolder(carried(old), switchboardFolder);
    expect(await reserveHolderBuild(switchboardFolder, old)).toBe(true);
    await installHolder(carried(BUILD_A), switchboardFolder, () => false);
    expect(existsSync(join(switchboardFolder, 'holder', old, 'holder.js'))).toBe(true);
    await installHolder(carried(BUILD_A), switchboardFolder, () => false, () => Date.now() + 11 * 60_000);
    expect(existsSync(join(switchboardFolder, 'holder', old))).toBe(false);
  });

  it('copies an installed build again when a file it lists is missing', async () => {
    const switchboardFolder = temp();

    await installHolder(carried(BUILD_A, 'first'), switchboardFolder);
    rmSync(join(switchboardFolder, 'holder', BUILD_A, 'node_modules', 'node-pty', 'package.json'));
    expect(await installHolder(carried(BUILD_A, 'second'), switchboardFolder)).toEqual({ build: BUILD_A });
    expect(readFileSync(join(switchboardFolder, 'holder', BUILD_A, 'holder.js'), 'utf8')).toBe('second');
    expect(existsSync(join(switchboardFolder, 'holder', BUILD_A, 'node_modules', 'node-pty', 'package.json'))).toBe(true);
  });

  it('lets two installs at once take turns, leaving the current build whole', async () => {
    const switchboardFolder = temp();
    const results = await Promise.all([installHolder(carried(BUILD_A), switchboardFolder, () => false), installHolder(carried(BUILD_B), switchboardFolder, () => false)]);

    expect(results).toEqual([{ build: BUILD_A }, { build: BUILD_B }]);

    const current = currentHolderBuild(switchboardFolder);

    expect(current).not.toBeNull();
    expect(existsSync(join(switchboardFolder, 'holder', current!, 'node_modules', 'node-pty', 'package.json'))).toBe(true);
  });

  it('refuses to reserve a build that is not installed whole', async () => {
    const switchboardFolder = temp();

    await installHolder(carried(BUILD_A), switchboardFolder);
    rmSync(join(switchboardFolder, 'holder', BUILD_A, 'holder.js'));
    expect(await reserveHolderBuild(switchboardFolder, BUILD_A)).toBe(false);
    expect(await reserveHolderBuild(switchboardFolder, BUILD_B)).toBe(false);
  });

  it('returns an error instead of throwing when the holder folder cannot be made', async () => {
    const switchboardFolder = temp();

    writeFileSync(join(switchboardFolder, 'holder'), 'a file');
    expect(await installHolder(carried(BUILD_A), switchboardFolder)).toMatchObject({ error: expect.stringContaining('could not be taken') as unknown });
  });

  it('refuses a carried folder without a valid manifest and changes nothing', async () => {
    const switchboardFolder = temp();
    const source = carried(BUILD_A);

    writeFileSync(join(source, 'manifest.json'), '{"build":"short","files":[]}');
    expect(await installHolder(source, switchboardFolder)).toEqual({ error: `${join(source, 'manifest.json')} is missing or invalid.` });
    expect(currentHolderBuild(switchboardFolder)).toBeNull();
  });

  it('returns the error of a copy that fails, and names no build current', async () => {
    const switchboardFolder = temp();
    const source = carried(BUILD_A);

    rmSync(join(source, 'holder.js'));

    const result = await installHolder(source, switchboardFolder);

    expect(result).toMatchObject({ error: expect.stringContaining(`The terminal holder could not be installed in ${join(switchboardFolder, 'holder', BUILD_A)}:`) as unknown });
    expect(currentHolderBuild(switchboardFolder)).toBeNull();
  });

  it('reads no current build when its folder is gone', async () => {
    const switchboardFolder = temp();

    await installHolder(carried(BUILD_A), switchboardFolder);
    rmSync(join(switchboardFolder, 'holder', BUILD_A), { recursive: true });
    expect(currentHolderBuild(switchboardFolder)).toBeNull();
  });
});
