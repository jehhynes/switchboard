import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { fileURLToPath } from 'node:url';
import { findBlocked, LIST, parseBatch, parseIndex, parseNames } from '../../../tools/blocked-names.mjs';

describe('findBlocked', () => {
  it('reports each file, line and match for a blocked name in any case', () => {
    const files = [['docs/a.md', 'Intro\nSee example.com/Acme/app and ACME.\n'], ['src/b.ts', "const project = 'acme';\r\n"]];

    expect(findBlocked(files, ['acme'])).toEqual(['docs/a.md:2: Acme', 'docs/a.md:2: ACME', 'src/b.ts:1: acme']);
  });

  it('ignores a blocked name inside a longer word', () => {
    expect(findBlocked([['a.ts', 'myacme acmes acme_app\n']], ['acme'])).toEqual([]);
  });

  it('skips binary files and the blocked names list', () => {
    expect(findBlocked([['a.png', 'acme\0'], [LIST, 'acme\n'], ['b.ts', 'acme']], ['acme'])).toEqual(['b.ts:1: acme']);
  });

  it('matches a blocked name containing regex characters literally', () => {
    expect(findBlocked([['a.ts', 'example.com examplexcom']], ['example.com'])).toEqual(['a.ts:1: example.com']);
  });

  it('skips comments and blank lines in the names list', () => {
    expect(parseNames('# names\r\n\n acme \r\nexample\n')).toEqual(['acme', 'example']);
  });

  it('reads at least two names from this repository\'s list', () => {
    expect(parseNames(readFileSync(fileURLToPath(new URL(`../../../${LIST}`, import.meta.url)), 'utf8')).length).toBeGreaterThanOrEqual(2);
  });
});

describe('parseIndex', () => {
  it('keeps index paths with spaces and newlines whole and drops submodules', () => {
    const text = '100644 aaa 0\tdocs/a b.md\0' + '120000 bbb 0\tlink\nname\0' + '160000 ccc 0\tvendor/shared lib\0';

    expect(parseIndex(text)).toEqual([{ mode: '100644', sha: 'aaa', path: 'docs/a b.md' }, { mode: '120000', sha: 'bbb', path: 'link\nname' }]);
  });
});

describe('parseBatch', () => {
  it('splits blobs with newlines and multibyte text by their byte size', () => {
    const one = Buffer.from('ä\nb'), two = Buffer.from('');
    const data = Buffer.concat([Buffer.from(`aaa blob ${one.length}\n`), one, Buffer.from('\n'), Buffer.from('bbb blob 0\n'), two, Buffer.from('\n')]);

    expect(parseBatch(data).map((blob) => blob.toString('utf8'))).toEqual(['ä\nb', '']);
  });

  it('throws when a batch names a missing object', () => {
    expect(() => parseBatch(Buffer.from('aaa missing\n'))).toThrow('git cat-file: aaa is missing');
  });
});
