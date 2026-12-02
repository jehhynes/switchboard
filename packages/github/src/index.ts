import { homedir } from 'node:os';
import type { Source, SourcePlugin, SourceSettings } from '@switchboard/core';
import { describeGithub, GITHUB_FIELDS, parseGithubConfig } from './config.js';
import { spawnGh } from './gh.js';
import { readRolesFile } from './source/roles.js';
import { GithubSource } from './source/source.js';

export * from './code-host/codeHost.js';
export * from './config.js';
export * from './gh.js';
export * from './source/keys.js';
export * from './source/roles.js';
export * from './source/source.js';
export * from './code-host/stack.js';

/** The GitHub source `name`, or why its settings are incomplete. */
export function githubSource(name: string, settings: SourceSettings): { source: Source } | { error: string } {
  const parsed = parseGithubConfig(settings.options, name);

  return 'error' in parsed ? parsed : { source: new GithubSource(parsed.config, spawnGh(parsed.config.ghPath), (path) => readRolesFile(path, homedir()), name) };
}

export const githubPlugin: SourcePlugin = {
  kind: 'github',
  label: 'GitHub',
  fields: GITHUB_FIELDS,
  optionsError: (options, name) => {
    const parsed = parseGithubConfig(options, name);

    return 'error' in parsed ? { key: parsed.key, message: parsed.error } : null;
  },
  describe: describeGithub,
  create: (name, settings) => githubSource(name, settings),
};
