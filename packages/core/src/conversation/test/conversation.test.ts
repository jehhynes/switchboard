import { describe, expect, it } from 'vitest';
import { sessionFolderKey } from '../conversation.js';

describe('sessionFolderKey (architecture.md § Server lifecycle, Platforms)', () => {
  it('compares item files without case, and folder hosts without case only where the file system has none', () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;

    try {
      Object.defineProperty(process, 'platform', { value: 'linux' });
      expect(sessionFolderKey('/home/op/.switchboard/windows/GH-7.code-workspace')).toBe('/home/op/.switchboard/windows/gh-7.code-workspace');
      expect(sessionFolderKey('/repo/Foo/')).toBe('/repo/Foo');
      expect(sessionFolderKey('/repo/Foo')).not.toBe(sessionFolderKey('/repo/foo'));
      expect(sessionFolderKey('/tmp/a\\b')).not.toBe(sessionFolderKey('/tmp/a/b'));
      expect(sessionFolderKey('/')).toBe('/');
      Object.defineProperty(process, 'platform', { value: 'win32' });
      expect(sessionFolderKey('D:\\git\\Support\\')).toBe('d:/git/support');
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
  });
});
