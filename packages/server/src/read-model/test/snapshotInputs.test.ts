import { mkdirSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { canonicalFolder } from '../../new-session/folders.js';
import type { Config } from '../../settings/config.js';
import { snapshotInputsOf } from '../snapshotInputs.js';
import { dir, useTempDir } from '../../conversation/test/conversationFixtures.js';

useTempDir();

describe('snapshotInputsOf', () => {
  it("gives each listed repository's real folder, which a link in the list resolves to, leaving out a folder that does not exist, and reads them again once the list changes", () => {
    const app = join(dir, 'app');
    const link = join(dir, 'app-link');

    mkdirSync(app);
    symlinkSync(app, link, 'junction');

    let repos = [{ name: 'acme/app', folder: link }, { name: 'gone', folder: join(dir, 'gone') }];
    const config = (): Config => ({ settings: { repos, sources: {} }, playbooks: new Map(), settingsError: null, playbookErrors: [] }) as unknown as Config;
    const inputs = snapshotInputsOf({
      config,
      sources: { enabled: () => [], view: () => ({ sources: [], sourceErrors: {} }) },
      held: { sessions: () => [], state: () => null, guarded: () => [] },
      lanes: { resumingIds: () => [] },
      hooks: { errors: () => ({ nodeError: null, hookErrors: {} }) },
      providers: { all: () => [] },
      kindInfo: () => undefined,
      keyLabels: () => ({}),
      configDir: dir,
      now: () => 0,
    } as unknown as Parameters<typeof snapshotInputsOf>[0]);

    expect(inputs().repoFolders).toEqual({ 'acme/app': canonicalFolder(app) });

    const moved = join(dir, 'app-moved');

    mkdirSync(moved);
    repos = [{ name: 'acme/app', folder: moved }];
    expect(inputs().repoFolders).toEqual({ 'acme/app': canonicalFolder(moved) });
  });
});
