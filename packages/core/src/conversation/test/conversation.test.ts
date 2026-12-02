import { describe, expect, it } from 'vitest';
import { hostKey } from '../conversation.js';

describe('hostKey (architecture.md § Hub lifecycle, Platforms)', () => {
  it('compares item files without case, and folder hosts without case only where the file system has none', () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;

    try {
      Object.defineProperty(process, 'platform', { value: 'linux' });
      expect(hostKey('/home/op/.switchboard/windows/GH-7.code-workspace')).toBe('/home/op/.switchboard/windows/gh-7.code-workspace');
      expect(hostKey('/repo/Foo/')).toBe('/repo/Foo');
      expect(hostKey('/repo/Foo')).not.toBe(hostKey('/repo/foo'));
      expect(hostKey('/tmp/a\\b')).not.toBe(hostKey('/tmp/a/b'));
      expect(hostKey('/')).toBe('/');
      Object.defineProperty(process, 'platform', { value: 'win32' });
      expect(hostKey('D:\\git\\Support\\')).toBe('d:/git/support');
    } finally {
      Object.defineProperty(process, 'platform', platform);
    }
  });
});
