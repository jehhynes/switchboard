import { isAbsolute } from 'node:path';
import type { Field, SourceIdentity, SourceOptionsParse, SourceSettingsSchema } from '@switchboard/core';

export interface GithubConfig {
  ghPath: string;
  /** The default repository, `owner/name` in lowercase: its issues keep bare keys, such as `18941` (PRD R44). */
  repo: string;
  /** Short display names of other repositories on the board, by `owner/name` in lowercase, such as `dash` (PRD R27). */
  labels: Record<string, string>;
  logins: string[];
  /** False puts an issue in the assigned state by its project status alone, whoever is assigned. */
  requireAssignee: boolean;
  /** True reads each issue's open blockers, so its work waits until they close (PRD R90). */
  waitForBlockers: boolean;
  /** True puts a closed issue in the assigned state like an open one, for a team that closes issues before merging (PRD R44). */
  includeClosed: boolean;
  project: { owner: string; number: number; statusField: string };
  /** Empty puts an issue in any status, or none, in the assigned state. */
  assignedStatuses: string[];
  /** Its first group is the issue number a worktree branch names. */
  branchPattern: RegExp;
  maxPages: number;
  /** A JSON file of `{login: {roles: string[]}}`, or null. Triage shows each comment author's roles from it. */
  rolesFile: string | null;
}

const REPO = /^[\w.-]+\/[\w.-]+$/;

/** A GitHub source's settings, in the order the Settings editor shows them. */
export const GITHUB_FIELDS: readonly Field[] = [
  { key: 'repo', label: 'Repository', type: 'text', hint: 'e.g. owner/name' },
  { key: 'labels', label: 'Labels', type: 'map' },
  { key: 'logins', label: 'Logins', type: 'list', help: 'One per line. Your GitHub logins: comments and commits by them are yours, and with Require assignee on, an issue assigned to any of them is yours.' },
  { key: 'requireAssignee', label: 'Require assignee', type: 'boolean', help: 'An issue in an assigned status is yours only while one of your logins is assigned. When off, its status alone decides, whoever is assigned.', default: true },
  { key: 'waitForBlockers', label: 'Wait for blockers', type: 'boolean', help: "An issue's work starts only once the issues blocking it close. Leave it off to start stacked work from a blocker's branch.", default: false },
  { key: 'includeClosed', label: 'Include closed issues', type: 'boolean', help: 'A closed issue in an assigned status is still yours, for a team that closes issues before they merge.', default: false },
  { key: 'project.owner', label: 'Project owner', type: 'text' },
  { key: 'project.number', label: 'Project number', type: 'integer' },
  { key: 'project.statusField', label: 'Status field', type: 'text', default: 'Status' },
  { key: 'assignedStatuses', label: 'Assigned statuses', type: 'list', help: 'One per line. An issue in one of these project statuses is yours. Empty, an issue in any status, or none, is yours.' },
  { key: 'rolesFile', label: 'Roles file', type: 'text', help: 'A JSON file of {"login": {"roles": ["tester"]}}. Triage shows each comment author\'s roles. Starts with ~ or is absolute.', advanced: true },
  { key: 'branchPattern', label: 'Branch pattern', type: 'text', help: 'A regular expression whose first group is the issue number a worktree branch names.', default: '^(\\d+)-', advanced: true },
  { key: 'ghPath', label: 'gh path', type: 'text', default: 'gh', advanced: true },
  { key: 'maxPages', label: 'Page limit', type: 'integer', help: 'A poll that needs more pages of 100 issues fails.', default: 5, advanced: true },
];

const KEYS = new Set(GITHUB_FIELDS.map((field) => field.key.split('.')[0]!));
const DEFAULTS: Readonly<Record<string, unknown>> = Object.fromEntries(GITHUB_FIELDS.flatMap((field) => (field.default === undefined ? [] : [[field.key, field.default]])));

function strings(value: unknown): string[] | null {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string' && entry !== '') ? (value as string[]) : null;
}

/** Whether an issue's project status puts it in the assigned state: any status, or none, while no status is configured. */
export function inAssignedStatus(config: GithubConfig, status: string | undefined): boolean {
  return config.assignedStatuses.length === 0 || (status !== undefined && config.assignedStatuses.includes(status));
}

/**
 * The default repository, labels and project board a GitHub source's keys name, read as far as they are valid: an invalid source still keeps
 * its default repository and board from every other source (PRD R3, R44).
 */
export function describeGithub(options: Record<string, unknown>): SourceIdentity {
  const { repo, labels, project } = options;
  const board = project as { owner?: unknown; number?: unknown } | undefined;

  return {
    defaultRepository: typeof repo === 'string' ? { repository: repo.toLowerCase(), setting: 'repo' } : null,
    labels: Object.entries(typeof labels === 'object' && labels !== null ? labels : {}).flatMap(([key, label]) =>
      typeof label === 'string' ? [{ repository: key.toLowerCase(), label, setting: `labels.${key}` }] : [],
    ),
    claims: typeof board?.owner === 'string' && typeof board.number === 'number' ? [{ name: `project ${board.owner.toLowerCase()}/${board.number}`, setting: 'project' }] : [],
  };
}

/** Reads a GitHub source's own keys. The source refuses to poll until repo, logins and project are set. */
export function parseGithubConfig(options: Record<string, unknown>): SourceOptionsParse<GithubConfig> {
  const unknown = Object.keys(options).filter((key) => !KEYS.has(key));
  const issue = (path: string, message: string): SourceOptionsParse<GithubConfig> => ({ value: null, issues: [{ path, message }] });

  if (unknown.length > 0) {
    return issue(unknown[0]!, `${unknown[0]} is not a setting.`);
  }

  const {
    ghPath = DEFAULTS['ghPath'],
    repo,
    labels = {},
    logins,
    requireAssignee = DEFAULTS['requireAssignee'],
    waitForBlockers = DEFAULTS['waitForBlockers'],
    includeClosed = DEFAULTS['includeClosed'],
    project,
    assignedStatuses = [],
    branchPattern = DEFAULTS['branchPattern'],
    maxPages = DEFAULTS['maxPages'],
    rolesFile = '',
  } = options;

  if (typeof repo !== 'string' || !REPO.test(repo)) {
    return issue('repo', 'repo must be set to owner/name.');
  }

  if (typeof labels !== 'object' || labels === null || Array.isArray(labels)) {
    return issue('labels', 'labels must map owner/name to a label.');
  }

  for (const [key, label] of Object.entries(labels)) {
    if (!REPO.test(key)) {
      return issue(`labels.${key}`, `labels.${key}: the key must be owner/name.`);
    }

    if (typeof label !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(label)) {
      return issue(`labels.${key}`, `labels.${key} must be lowercase letters, digits and hyphens.`);
    }
  }

  const loginList = strings(logins);

  if (loginList === null || loginList.length === 0) {
    return issue('logins', 'logins must list at least one login.');
  }

  if (typeof requireAssignee !== 'boolean') {
    return issue('requireAssignee', 'requireAssignee must be true or false.');
  }

  if (typeof waitForBlockers !== 'boolean') {
    return issue('waitForBlockers', 'waitForBlockers must be true or false.');
  }

  if (typeof includeClosed !== 'boolean') {
    return issue('includeClosed', 'includeClosed must be true or false.');
  }

  const p = project as { owner?: unknown; number?: unknown; statusField?: unknown } | undefined;

  if (typeof p?.owner !== 'string' || p.owner === '' || typeof p.number !== 'number' || !Number.isInteger(p.number)) {
    return issue('project', 'project must give owner and number.');
  }

  const statuses = strings(assignedStatuses);

  if (statuses === null) {
    return issue('assignedStatuses', 'assignedStatuses must list statuses.');
  }

  if (typeof ghPath !== 'string' || ghPath === '') {
    return issue('ghPath', 'ghPath must be a path.');
  }

  if (typeof maxPages !== 'number' || !Number.isInteger(maxPages) || maxPages < 1) {
    return issue('maxPages', 'maxPages must be a whole number of at least 1.');
  }

  const rolesPath = typeof rolesFile === 'string' ? rolesFile.trim() : null;

  if (rolesPath === null || (rolesPath !== '' && !isAbsolute(rolesPath) && !/^~([\\/]|$)/.test(rolesPath))) {
    return issue('rolesFile', 'rolesFile must be an absolute path or start with ~.');
  }

  let pattern: RegExp;

  try {
    pattern = new RegExp(String(branchPattern));
  } catch {
    return issue('branchPattern', 'branchPattern is not a valid regular expression.');
  }

  return {
    issues: [],
    value: {
      ghPath,
      repo: repo.toLowerCase(),
      labels: Object.fromEntries(Object.entries(labels as Record<string, string>).map(([key, label]) => [key.toLowerCase(), label])),
      logins: loginList,
      requireAssignee,
      waitForBlockers,
      includeClosed,
      project: { owner: p.owner, number: p.number, statusField: typeof p.statusField === 'string' && p.statusField !== '' ? p.statusField : (DEFAULTS['project.statusField'] as string) },
      assignedStatuses: statuses,
      branchPattern: pattern,
      maxPages,
      rolesFile: rolesPath === '' ? null : rolesPath,
    },
  };
}

/** A GitHub source's settings: its fields and its parse. */
export const GITHUB_SETTINGS: SourceSettingsSchema<GithubConfig> = { fields: GITHUB_FIELDS, parse: parseGithubConfig };
