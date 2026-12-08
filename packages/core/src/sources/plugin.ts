import type { Field } from '../settings/field.js';
import type { SourceIdentity } from '../settings/settings.js';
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

/**
 * A source's own key at fault: its path under the source, such as `repo` or `labels.acme/app`, and the text after it, such as
 * `must be set to owner/name.`; the server shows `sources.<name>.<path> <text>`, as `sources.github.repo must be set to owner/name.`.
 */
export interface SourceOptionsIssue {
  path: string;
  text: string;
}

/** A source's own keys read: the value `create` takes, or each key at fault, at least one. */
export type SourceOptionsParse<T> = { value: T; issues: readonly [] } | { value: null; issues: readonly SourceOptionsIssue[] };

/** A source kind's settings, declared once: the parse that load, check and save use, and the fields the Settings editor draws. */
export interface SourceSettingsSchema<T> {
  /** Reads the keys settings.json holds beside the source's common keys. */
  parse(options: Record<string, unknown>): SourceOptionsParse<T>;
  fields: readonly Field[];
}

/** What the server gives a plugin to build a source. */
export interface SourcePluginContext {
  /** The bash executable that runs the operator's commands, such as Git Bash on Windows. */
  bash: string;
  /** Each distinct link of a kind the server knows in the texts, in order of first appearance, such as the GitHub issues a ticket's thread names (PRD R61). */
  findLinks(texts: readonly string[]): SourceLink[];
}

/**
 * A source plugin (PRD R1): a built-in one, or the default export of a module that `plugins` names. The server reads a source's own keys with
 * `settings.parse` and builds a source whose keys are valid with `create`.
 */
export interface SourcePlugin<T = unknown> {
  /** Lowercase letters, digits and hyphens, such as `github`. */
  kind: string;
  /** The name the page shows, such as `GitHub`. */
  label: string;
  icon?: SourceIcon;
  /** What ticket keys of the source named after the kind start with in place of its name, such as `gh` in `gh 18941`. */
  keyLabel?: string;
  settings: SourceSettingsSchema<T>;
  /** The default repository, repository labels and claims these keys give, also when they are invalid; a kind without it gives none. */
  describe?(options: Record<string, unknown>): SourceIdentity;
  /** The source `name`, from the value `settings.parse` gave. */
  create(name: string, value: T, ports: SourcePluginContext): Source;
}
