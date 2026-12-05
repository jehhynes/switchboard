import type { Field } from '../settings/field.js';
import type { SourceIdentity, SourceSettings } from '../settings/settings.js';
import type { Source, SourceLink } from './source.js';

/** A colour for each of the page's themes. */
export interface ThemeColor {
  dark: string;
  light: string;
}

/** An SVG path for a source kind, which the page draws in the list header, on its ticket keys, in History and on link tabs. */
export interface SourceIcon {
  viewBox: string;
  path: string;
  /** One colour for both themes, or one for each. */
  color?: string | ThemeColor;
  /** Width in pixels; height stays 16 pixels. */
  width?: number;
  fillRule?: 'nonzero' | 'evenodd';
  /** The path is drawn as a thin outline rather than filled. */
  outline?: true;
  /** The colour of the kind's ticket key pills, their border and a tint of their fill; without it they are plain. */
  keyColor?: ThemeColor;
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
  /** What ticket keys of the source named after the kind start with in place of its name, such as `gh` in `gh 18941`. */
  keyLabel?: string;
  fields?: readonly Field[];
  /** Null when the source's own keys are valid; a message alone names no key. */
  optionsError(options: Record<string, unknown>, name: string): SourceOptionsIssue | string | null;
  /** The default repository, repository labels and claims these keys give, also when they are invalid; a kind without it gives none. */
  describe?(options: Record<string, unknown>): SourceIdentity;
  create(name: string, settings: SourceSettings, context: SourcePluginContext): { source: Source } | { error: string };
}
