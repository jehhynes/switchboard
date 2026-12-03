import { mkdirSync } from 'node:fs';
import { switchboardFolderOf } from '@switchboard/core';
import { describe, expect, it } from 'vitest';
import { holdHubLock, releaseHubLock } from '../hubLock.js';
import { tempHome as makeHome } from '../../test/helpers.js';

/** A home with its Switchboard directory, as the hub creates it before taking the lock. */
function tempHome(): { home: string; remove(): void } {
  const made = makeHome();

  mkdirSync(switchboardFolderOf(made.home), { recursive: true });

  return made;
}

describe('holdHubLock', () => {
  it('lets one holder in at a time and frees the lock on release', async () => {
    const { home, remove } = tempHome();

    try {
      const first = await holdHubLock(home);

      expect(first).not.toBeNull();
      expect(await holdHubLock(home)).toBeNull();

      await releaseHubLock(first!);

      const second = await holdHubLock(home);

      expect(second).not.toBeNull();
      await releaseHubLock(second!);
    } finally {
      remove();
    }
  });

  it('gives separate folders separate locks', async () => {
    const one = tempHome();
    const two = tempHome();

    try {
      const a = await holdHubLock(one.home);
      const b = await holdHubLock(two.home);

      expect(a).not.toBeNull();
      expect(b).not.toBeNull();
      await releaseHubLock(a!);
      await releaseHubLock(b!);
    } finally {
      one.remove();
      two.remove();
    }
  });
});
