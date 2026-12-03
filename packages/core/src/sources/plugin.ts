import type { Field } from '../settings/field.js';
import type { SourceIdentity, SourceSettings } from '../settings/settings.js';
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

/** Why a source's keys are invalid, and the key that is, such as `project` or `labels.acme/app`. */
export interface SourceOptionsIssue {
  key: string;
  message: string;
}

/** What the server gives a plugin to build a source. */
export interface SourcePluginContext {
  /** The bash executable that runs the operator's commands, such as Git Bash on Windows. */
  bash: string;
  /** Each distinct link of a kind the server knows in the texts, in order of first appearance, such as the GitHub issues a ticket's thread names (PRD R61). */
  findLinks(texts: readonly string[]): SourceLink[];
}

/**
 * A source plugin (PRD R1): a built-in one, or the default export of a module that `plugins` names. The server builds each source whose kind
 * is the plugin's with `create`, and checks its keys with `optionsError`.
 */
export interface SourcePlugin {
  /** Lowercase letters, digits and hyphens, such as `github`. */
  kind: string;
  /** The name the page shows, such as `GitHub`. */
  label: string;
  icon?: SourceIcon;
  fields?: readonly Field[];
  /** Null when the source's own keys are valid; a message alone names no key. */
  optionsError(options: Record<string, unknown>, name: string): SourceOptionsIssue | string | null;
  /** The default repository, repository labels and claims these keys give, also when they are invalid; a kind without it gives none. */
  describe?(options: Record<string, unknown>): SourceIdentity;
  create(name: string, settings: SourceSettings, context: SourcePluginContext): { source: Source } | { error: string };
}
