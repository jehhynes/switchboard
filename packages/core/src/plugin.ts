import type { SourceIdentity, SourceSettings } from './settings.js';
import type { Source, SourceLink } from './source.js';

/** A filled SVG path for a source kind. */
export interface SourceIcon {
  viewBox: string;
  path: string;
  color?: string;
  /** Width in pixels; height stays 16 pixels. */
  width?: number;
  fillRule?: 'nonzero' | 'evenodd';
}

/**
 * A source setting: the Settings editor shows each as a field, but for a `map` of strings by key, such as GitHub's `labels`, which only
 * settings.json sets.
 */
export interface SourceField {
  /** The option key, with `.` for a nested key, such as `project.owner`. */
  key: string;
  label: string;
  type: 'text' | 'integer' | 'boolean' | 'list' | 'map';
  help?: string;
  /** The value when the key is unset: shown as `Default: <value>` in an empty field, a checkbox's state, or a list's lines. */
  default?: string | number | boolean | readonly string[];
  /** Shown in an empty field in place of the default, such as `e.g. owner/name`. */
  hint?: string;
  /** The older form of `default` and `hint` together: shown as written in an empty field, and `true` checks a checkbox. */
  placeholder?: string;
  /** Shown under Advanced. */
  advanced?: boolean;
}

/** Why a source's keys are invalid, and the key that is, such as `project` or `labels.acme/app`. */
export interface SourceOptionsIssue {
  key: string;
  message: string;
}

/** What the hub gives a plugin to build a source. */
export interface SourcePluginContext {
  /** The bash executable that runs the operator's commands, such as Git Bash on Windows. */
  bash: string;
  /** Each distinct link of a kind the hub knows in the texts, in order of first appearance, such as the GitHub issues a ticket's thread names (PRD R61). */
  findLinks(texts: readonly string[]): SourceLink[];
}

/**
 * A source plugin (PRD R1): a built-in one, or the default export of a module that `plugins` names. The hub builds each source whose kind
 * is the plugin's with `create`, and checks its keys with `optionsError`.
 */
export interface SourcePlugin {
  /** Lowercase letters, digits and hyphens, such as `github`. */
  kind: string;
  /** The name the page shows, such as `GitHub`. */
  label: string;
  icon?: SourceIcon;
  fields?: readonly SourceField[];
  /** Null when the source's own keys are valid; a message alone names no key. */
  optionsError(options: Record<string, unknown>, name: string): SourceOptionsIssue | string | null;
  /** The home repository, repository labels and claims these keys give, also when they are invalid; a kind without it gives none. */
  describe?(options: Record<string, unknown>): SourceIdentity;
  create(name: string, settings: SourceSettings, context: SourcePluginContext): { source: Source } | { error: string };
}
