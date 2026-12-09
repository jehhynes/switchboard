import { mkdirSync } from 'node:fs';
import { switchboardFolderOf } from '@switchboard/core/folders/paths';
import { describe, expect, it } from 'vitest';
import { holdServerLock, releaseServerLock } from '../serverLock.js';
import { tempHome as makeHome } from '../../test/helpers.js';

/** A home with its Switchboard directory, as the server creates it before taking the lock. */
function tempHome(): { home: string; remove(): void } {
  const made = makeHome();

  mkdirSync(switchboardFolderOf(made.home), { recursive: true });

  return made;
}

describe('holdServerLock', () => {
  it('lets one holder in at a time and frees the lock on release', async () => {
    const { home, remove } = tempHome();

    try {
      const first = await holdServerLock(home);

      expect(first).not.toBeNull();
      expect(await holdServerLock(home)).toBeNull();

      await releaseServerLock(first!);

      const second = await holdServerLock(home);

      expect(second).not.toBeNull();
      await releaseServerLock(second!);
    } finally {
      remove();
    }
  });

  it('gives separate folders separate locks', async () => {
    const one = tempHome();
    const two = tempHome();

    try {
      const a = await holdServerLock(one.home);
      const b = await holdServerLock(two.home);

      expect(a).not.toBeNull();
      expect(b).not.toBeNull();
      await releaseServerLock(a!);
      await releaseServerLock(b!);
    } finally {
      one.remove();
      two.remove();
    }
  });
});
