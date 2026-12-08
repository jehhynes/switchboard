/**
 * A problem in settings.json, at the settings path it concerns, such as `sources.acme.repo`, `playbooks.dev:build.template`, or `''` for the
 * whole file. Its scope is whose failure rule applies when the server loads the file (PRD R42, R54): `file` keeps the last valid settings,
 * `source` disables that source, `playbook` leaves that playbook out, and `warning` loads the file and logs it. A save is refused by any
 * issue but a warning.
 */
export interface Issue {
  path: string;
  /** A full sentence, which names the path or, for a playbook, starts with `playbooks.<name>: `. */
  message: string;
  scope: 'file' | 'source' | 'playbook' | 'warning';
}
