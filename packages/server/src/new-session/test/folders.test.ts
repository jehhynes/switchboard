import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { canonicalFolder } from '../folders.js';
import { useTempDir, dir } from '../../conversation/test/conversationFixtures.js';

useTempDir();

describe('canonicalFolder', () => {
  it('gives every spelling of a folder, by a link or in another case, its one real path, and none to a path that is no folder or is named like a workspace file', () => {
    const support = join(dir, 'Support');
    const link = join(dir, 'support-link');

    mkdirSync(support);
    symlinkSync(support, link, 'junction');

    const real = canonicalFolder(support)!;

    for (const spelling of [link, `${support}${sep}`, ...(process.platform === 'win32' ? [support.toUpperCase(), support.toLowerCase()] : [])]) {
      expect(canonicalFolder(spelling)).toBe(real);
    }

    writeFileSync(join(dir, 'a.txt'), '');
    mkdirSync(join(dir, 'odd.code-workspace'));
    expect(canonicalFolder(join(dir, 'missing'))).toBeNull();
    expect(canonicalFolder(join(dir, 'a.txt'))).toBeNull();
    expect(canonicalFolder(join(dir, 'odd.code-workspace'))).toBeNull();
  });
});
