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

/** GitHub's mark, in GitHub's colour for each theme, which its ticket key pills take too. */
const GITHUB_COLOR = { dark: '#f0f6fc', light: '#1f2328' };

export const githubPlugin: SourcePlugin = {
  kind: 'github',
  label: 'GitHub',
  icon: {
    viewBox: '0 0 24 24',
    path: 'M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.385.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61C4.422 18.07 3.633 17.7 3.633 17.7c-1.087-.744.084-.729.084-.729 1.205.084 1.838 1.236 1.838 1.236 1.07 1.835 2.809 1.305 3.495.998.108-.776.417-1.305.76-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.54-1.523.105-3.176 0 0 1.005-.322 3.3 1.23.96-.267 1.98-.399 3-.405 1.02.006 2.04.138 3 .405 2.28-1.552 3.285-1.23 3.285-1.23.645 1.653.24 2.873.12 3.176.765.84 1.23 1.91 1.23 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12',
    color: GITHUB_COLOR,
    keyColor: GITHUB_COLOR,
  },
  keyLabel: 'gh',
  fields: GITHUB_FIELDS,
  optionsError: (options, name) => {
    const parsed = parseGithubConfig(options, name);

    return 'error' in parsed ? { key: parsed.key, message: parsed.error } : null;
  },
  describe: describeGithub,
  create: (name, settings) => githubSource(name, settings),
};
