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
    const volantFolder = temp();
    const holder = join(volantFolder, 'holder');
    const old = 'cccccccccccccccc';
    const kept = ['notes.txt', 'DDDDDDDDDDDDDDDD/notes.txt', 'cccccccccccccccc-backup/notes.txt', 'cccccccccccccccc.123.old/notes.txt', 'cccccccccccccccc.123.456.tmp/notes.txt'];

    for (const file of [...kept, `${old}/holder.js`, `${old}.123.tmp/holder.js`, `${old}.123.456.old/holder.js`]) {
      mkdirSync(join(holder, file, '..'), { recursive: true });
      writeFileSync(join(holder, file), file);
    }

    expect(await installHolder(carried(BUILD_A), volantFolder, () => false, () => Date.now() + 3_600_000)).toEqual({ build: BUILD_A });

    for (const file of kept) {
      expect(readFileSync(join(holder, file), 'utf8')).toBe(file);
    }

    expect(existsSync(join(holder, old))).toBe(false);
    expect(existsSync(join(holder, `${old}.123.tmp`))).toBe(false);
    expect(existsSync(join(holder, `${old}.123.456.old`))).toBe(false);
    expect(readFileSync(join(holder, BUILD_A, 'holder.js'), 'utf8')).toBe('holder');
    expect(lockAddress('C:/h', 'holder-install', 'win32')).toMatch(/^\\\\\.\\pipe\\volant-holder-install-[0-9a-f]{16}$/);
  });
});

describe('installHolder', () => {
  it('copies the build into its own folder and names it current', async () => {
    const volantFolder = temp();

    expect(await installHolder(carried(BUILD_A), volantFolder)).toEqual({ build: BUILD_A });
    expect(readFileSync(join(volantFolder, 'holder', BUILD_A, 'holder.js'), 'utf8')).toBe('holder');
    expect(existsSync(join(volantFolder, 'holder', BUILD_A, 'node_modules', 'node-pty', 'package.json'))).toBe(true);
    expect(currentHolderBuild(volantFolder)).toBe(BUILD_A);
  });

  it('leaves an installed build as it is', async () => {
    const volantFolder = temp();

    await installHolder(carried(BUILD_A, 'first'), volantFolder);
    await installHolder(carried(BUILD_A, 'second'), volantFolder);
    expect(readFileSync(join(volantFolder, 'holder', BUILD_A, 'holder.js'), 'utf8')).toBe('first');
  });

  it('removes other builds, except the build of a holder that still runs', async () => {
    const volantFolder = temp();
    const old = 'cccccccccccccccc';

    await installHolder(carried(old), volantFolder);
    await installHolder(carried(BUILD_A), volantFolder);
    writeFileSync(join(volantFolder, 'holder.json'), JSON.stringify({ protocol: 1, build: BUILD_A, port: 5000, token: 't', pid: 4242, startedAt: 'x' }));
    expect(await installHolder(carried(BUILD_B), volantFolder, (pid) => pid === 4242)).toEqual({ build: BUILD_B });
    expect(existsSync(join(volantFolder, 'holder', old))).toBe(false);
    expect(existsSync(join(volantFolder, 'holder', BUILD_A, 'holder.js'))).toBe(true);
    expect(currentHolderBuild(volantFolder)).toBe(BUILD_B);
    await installHolder(carried(BUILD_B), volantFolder, () => false);
    expect(existsSync(join(volantFolder, 'holder', BUILD_A))).toBe(false);
  });

  it('leaves files and folders that are not builds', async () => {
    const volantFolder = temp();

    mkdirSync(join(volantFolder, 'holder', 'other'), { recursive: true });
    writeFileSync(join(volantFolder, 'holder', 'other', 'keep.txt'), 'keep');
    writeFileSync(join(volantFolder, 'holder', 'notes.json'), '{}');
    expect(await installHolder(carried(BUILD_A), volantFolder, () => false, () => Date.now() + 3_600_000)).toEqual({ build: BUILD_A });
    expect(readFileSync(join(volantFolder, 'holder', 'other', 'keep.txt'), 'utf8')).toBe('keep');
    expect(existsSync(join(volantFolder, 'holder', 'notes.json'))).toBe(true);
  });

  it('keeps a build a server reserved in the last 10 minutes, and removes it once the reservation is older', async () => {
    const volantFolder = temp();
    const old = 'cccccccccccccccc';

    await installHolder(carried(old), volantFolder);
    expect(await reserveHolderBuild(volantFolder, old)).toBe(true);
    await installHolder(carried(BUILD_A), volantFolder, () => false);
    expect(existsSync(join(volantFolder, 'holder', old, 'holder.js'))).toBe(true);
    await installHolder(carried(BUILD_A), volantFolder, () => false, () => Date.now() + 11 * 60_000);
    expect(existsSync(join(volantFolder, 'holder', old))).toBe(false);
  });

  it('copies an installed build again when a file it lists is missing', async () => {
    const volantFolder = temp();

    await installHolder(carried(BUILD_A, 'first'), volantFolder);
    rmSync(join(volantFolder, 'holder', BUILD_A, 'node_modules', 'node-pty', 'package.json'));
    expect(await installHolder(carried(BUILD_A, 'second'), volantFolder)).toEqual({ build: BUILD_A });
    expect(readFileSync(join(volantFolder, 'holder', BUILD_A, 'holder.js'), 'utf8')).toBe('second');
    expect(existsSync(join(volantFolder, 'holder', BUILD_A, 'node_modules', 'node-pty', 'package.json'))).toBe(true);
  });

  it('lets two installs at once take turns, leaving the current build whole', async () => {
    const volantFolder = temp();
    const results = await Promise.all([installHolder(carried(BUILD_A), volantFolder, () => false), installHolder(carried(BUILD_B), volantFolder, () => false)]);

    expect(results).toEqual([{ build: BUILD_A }, { build: BUILD_B }]);

    const current = currentHolderBuild(volantFolder);

    expect(current).not.toBeNull();
    expect(existsSync(join(volantFolder, 'holder', current!, 'node_modules', 'node-pty', 'package.json'))).toBe(true);
  });

  it('refuses to reserve a build that is not installed whole', async () => {
    const volantFolder = temp();

    await installHolder(carried(BUILD_A), volantFolder);
    rmSync(join(volantFolder, 'holder', BUILD_A, 'holder.js'));
    expect(await reserveHolderBuild(volantFolder, BUILD_A)).toBe(false);
    expect(await reserveHolderBuild(volantFolder, BUILD_B)).toBe(false);
  });

  it('returns an error instead of throwing when the holder folder cannot be made', async () => {
    const volantFolder = temp();

    writeFileSync(join(volantFolder, 'holder'), 'a file');
    expect(await installHolder(carried(BUILD_A), volantFolder)).toMatchObject({ error: expect.stringContaining('could not be taken') as unknown });
  });

  it('refuses a carried folder without a valid manifest and changes nothing', async () => {
    const volantFolder = temp();
    const source = carried(BUILD_A);

    writeFileSync(join(source, 'manifest.json'), '{"build":"short","files":[]}');
    expect(await installHolder(source, volantFolder)).toEqual({ error: `${join(source, 'manifest.json')} is missing or invalid.` });
    expect(currentHolderBuild(volantFolder)).toBeNull();
  });

  it('returns the error of a copy that fails, and names no build current', async () => {
    const volantFolder = temp();
    const source = carried(BUILD_A);

    rmSync(join(source, 'holder.js'));

    const result = await installHolder(source, volantFolder);

    expect(result).toMatchObject({ error: expect.stringContaining(`The terminal holder could not be installed in ${join(volantFolder, 'holder', BUILD_A)}:`) as unknown });
    expect(currentHolderBuild(volantFolder)).toBeNull();
  });

  it('reads no current build when its folder is gone', async () => {
    const volantFolder = temp();

    await installHolder(carried(BUILD_A), volantFolder);
    rmSync(join(volantFolder, 'holder', BUILD_A), { recursive: true });
    expect(currentHolderBuild(volantFolder)).toBeNull();
  });
});
