/**
 * A setting a source kind, a provider or the server's own section declares: checked by its type, and drawn by Settings as a field, but for a
 * `map` of strings by key, such as GitHub's `labels`, which only settings.json sets. Settings chooses the page and section a field goes on.
 */
export interface Field {
  /** Its key under its owner's section, with `.` for a nested key, such as `project.owner` or `codex.permissionMode`. */
  key: string;
  label: string;
  /** `path` is text that cannot be empty, such as an executable. */
  type: 'text' | 'integer' | 'boolean' | 'list' | 'map' | 'path' | 'select';
  help?: string;
  /** The value when the key is unset: shown as `Default: <value>` in an empty field, a checkbox's state, or a list's lines. */
  default?: string | number | boolean | readonly string[];
  /** Shown in an empty field in place of the default, such as `e.g. owner/name`. */
  hint?: string;
  /**
   * The older form of `default` and `hint` together: shown as written in an empty field, and `true` checks a checkbox. No built-in declares it;
   * it stays for plugin modules outside the repository (R5) written before `default` and `hint`.
   */
  placeholder?: string;
  /** A select's choices. */
  options?: readonly string[];
  /** A choice's label where it is not the choice itself; `''` labels leaving the key unset, offered first. */
  optionLabels?: Readonly<Record<string, string>>;
  /** An integer's smallest and largest values; the settings parser refuses a value outside them, but for a source kind, which checks its own keys. */
  min?: number;
  max?: number;
  /** Shown after an integer field, such as `s`. */
  unit?: string;
  /** Rarely changed: Settings draws it apart from the owner's everyday fields. */
  advanced?: boolean;
}
