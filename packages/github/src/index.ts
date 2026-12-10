import { homedir } from 'node:os';
import type { SourcePlugin } from '@volant/domain/contract/source';
import { describeGithub, GITHUB_SETTINGS } from './config.js';
import type { GithubConfig } from './config.js';
import { spawnGh } from './gh.js';
import { GITHUB_ICON } from './links.js';
import { readRolesFile } from './source/roles.js';
import { GithubSource } from './source/source.js';

export * from './code-host/codeHost.js';
export * from './config.js';
export * from './gh.js';
export * from './source/keys.js';
export * from './source/roles.js';
export * from './source/source.js';
export * from './code-host/stack.js';

export const githubPlugin: SourcePlugin<GithubConfig> = {
  kind: 'github',
  label: 'GitHub',
  icon: GITHUB_ICON,
  keyLabel: 'gh',
  settings: GITHUB_SETTINGS,
  describe: describeGithub,
  create: (name, config) => new GithubSource(config, spawnGh(config.ghPath), (path) => readRolesFile(path, homedir()), name),
};
