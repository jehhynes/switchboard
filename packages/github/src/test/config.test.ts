import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { describeGithub, GITHUB_FIELDS, parseGithubConfig } from '../config.js';
import { ghArgs, ghError } from '../gh.js';

const VALID = { repo: 'acme/widgets', logins: ['work-login'], project: { owner: 'acme', number: 3 }, assignedStatuses: ['⚒️ Dev'] };

describe('parseGithubConfig', () => {
  it('applies defaults', () => {
    expect(parseGithubConfig(VALID)).toEqual({
      issues: [],
      value: {
        ghPath: 'gh',
        repo: 'acme/widgets',
        labels: {},
        logins: ['work-login'],
        requireAssignee: true,
        waitForBlockers: false,
        includeClosed: false,
        project: { owner: 'acme', number: 3, statusField: 'Status' },
        assignedStatuses: ['⚒️ Dev'],
        branchPattern: /^(\d+)-/,
        maxPages: 5,
        rolesFile: null,
      },
    });
  });

  it('reads the default repository and labels in lowercase, and refuses a label key or value it cannot use (PRD R27, R44)', () => {
    expect(parseGithubConfig({ ...VALID, repo: 'Acme/Widgets', labels: { 'Acme/Widgets-Dashboard': 'dash' } })).toMatchObject({ value: { repo: 'acme/widgets', labels: { 'acme/widgets-dashboard': 'dash' } } });
    expect(parseGithubConfig({ ...VALID, labels: ['dash'] })).toEqual({ value: null, issues: [{ path: 'labels', message: 'labels must map owner/name to a label.' }] });
    expect(parseGithubConfig({ ...VALID, labels: { dashboard: 'dash' } })).toEqual({ value: null, issues: [{ path: 'labels.dashboard', message: 'labels.dashboard: the key must be owner/name.' }] });
    expect(parseGithubConfig({ ...VALID, labels: { 'acme/widgets-dashboard': 'Dash Board' } })).toEqual({ value: null, issues: [{ path: 'labels.acme/widgets-dashboard', message: 'labels.acme/widgets-dashboard must be lowercase letters, digits and hyphens.' }] });
  });

  it('declares every key it reads, labels included, for the Settings editor', () => {
    const full = { ...VALID, labels: { 'acme/tools': 'tools' }, requireAssignee: false, waitForBlockers: true, includeClosed: true, ghPath: 'gh', branchPattern: '^(\\d+)-', maxPages: 2, rolesFile: '' };

    expect(parseGithubConfig(full)).toMatchObject({ issues: [] });
    expect(new Set(GITHUB_FIELDS.map((field) => field.key.split('.')[0]))).toEqual(new Set(Object.keys(full)));
    expect(GITHUB_FIELDS.filter((field) => field.key.startsWith('project.')).map((field) => field.key)).toEqual(['project.owner', 'project.number', 'project.statusField']);
    expect(GITHUB_FIELDS.find((field) => field.key === 'labels')?.type).toBe('map');
  });

  it('keeps requireAssignee off', () => {
    expect(parseGithubConfig({ ...VALID, requireAssignee: false })).toMatchObject({ value: { requireAssignee: false } });
  });

  it('keeps waitForBlockers on', () => {
    expect(parseGithubConfig({ ...VALID, waitForBlockers: true })).toMatchObject({ value: { waitForBlockers: true } });
  });

  it('reads a missing or empty assignedStatuses as no status filter', () => {
    const { assignedStatuses: _, ...unset } = VALID;
    expect(parseGithubConfig(unset)).toMatchObject({ value: { assignedStatuses: [] } });
    expect(parseGithubConfig({ ...VALID, assignedStatuses: [] })).toMatchObject({ value: { assignedStatuses: [] } });
  });

  it('keeps includeClosed on', () => {
    expect(parseGithubConfig({ ...VALID, includeClosed: true })).toMatchObject({ value: { includeClosed: true } });
  });

  it('keeps a roles file that is absolute or starts with ~', () => {
    expect(parseGithubConfig({ ...VALID, rolesFile: ' ~/.claude/skills/sb-handoff/roster.json ' })).toMatchObject({ value: { rolesFile: '~/.claude/skills/sb-handoff/roster.json' } });
    expect(parseGithubConfig({ ...VALID, rolesFile: resolve('/roles.json') })).toMatchObject({ value: { rolesFile: resolve('/roles.json') } });
    expect(parseGithubConfig({ ...VALID, rolesFile: '' })).toMatchObject({ value: { rolesFile: null } });
  });

  it.each([
    [{ color: 'red' }, 'color is not a setting.', 'color'],
    [{ repo: '' }, 'repo must be set to owner/name.', 'repo'],
    [{ logins: [] }, 'logins must list at least one login.', 'logins'],
    [{ logins: [''] }, 'logins must list at least one login.', 'logins'],
    [{ requireAssignee: 'no' }, 'requireAssignee must be true or false.', 'requireAssignee'],
    [{ waitForBlockers: 'yes' }, 'waitForBlockers must be true or false.', 'waitForBlockers'],
    [{ includeClosed: 1 }, 'includeClosed must be true or false.', 'includeClosed'],
    [{ project: { owner: 'acme' } }, 'project must give owner and number.', 'project'],
    [{ assignedStatuses: 'Dev' }, 'assignedStatuses must list statuses.', 'assignedStatuses'],
    [{ assignedStatuses: [''] }, 'assignedStatuses must list statuses.', 'assignedStatuses'],
    [{ ghPath: '' }, 'ghPath must be a path.', 'ghPath'],
    [{ maxPages: 0 }, 'maxPages must be a whole number of at least 1.', 'maxPages'],
    [{ branchPattern: '(' }, 'branchPattern is not a valid regular expression.', 'branchPattern'],
    [{ rolesFile: 'roles.json' }, 'rolesFile must be an absolute path or start with ~.', 'rolesFile'],
    [{ rolesFile: 3 }, 'rolesFile must be an absolute path or start with ~.', 'rolesFile'],
  ])('rejects %j, naming the key', (patch, error, key) => {
    expect(parseGithubConfig({ ...VALID, ...patch })).toEqual({ value: null, issues: [{ path: key, message: error }] });
  });

  it('refuses until the operator sets the required values', () => {
    expect(parseGithubConfig({})).toEqual({ value: null, issues: [{ path: 'repo', message: 'repo must be set to owner/name.' }] });
  });
});

describe('describeGithub', () => {
  it('gives the default repository and labels in lowercase with the keys that name them, and claims the project board', () => {
    expect(describeGithub({ repo: 'Acme/App', labels: { 'Acme/Tools': 'tools', 'acme/web': 7 }, project: { owner: 'Acme', number: 3 } })).toEqual({
      defaultRepository: { repository: 'acme/app', setting: 'repo' },
      labels: [{ repository: 'acme/tools', label: 'tools', setting: 'labels.Acme/Tools' }],
      claims: [{ name: 'project acme/3', setting: 'project' }],
    });
  });

  it('describes the keys that are usable when the others are invalid or missing', () => {
    expect(describeGithub({})).toEqual({ defaultRepository: null, labels: [], claims: [] });
    expect(describeGithub({ repo: 7, labels: 'tools', project: { owner: 'acme', number: '3' } })).toEqual({ defaultRepository: null, labels: [], claims: [] });
    expect(describeGithub({ project: { owner: 'acme', number: 3 } }).claims).toEqual([{ name: 'project acme/3', setting: 'project' }]);
  });
});

describe('ghError', () => {
  it('names a missing gh, a sign-in failure and a timeout, and otherwise passes stderr through', () => {
    expect(ghError('C:/gh.exe', 'ENOENT', false, '')).toBe('The GitHub CLI was not found at C:/gh.exe. Install it or set ghPath in the source\'s settings.');
    expect(ghError('gh', 4, false, 'To get started with GitHub CLI, please run:  gh auth login')).toBe('The GitHub CLI is not signed in. Run gh auth login.');
    expect(ghError('gh', null, true, '')).toBe('GitHub did not answer within 30 seconds.');
    expect(ghError('gh', 1, false, ' gh: Could not resolve to an Issue \n')).toBe('gh: Could not resolve to an Issue');
    expect(ghError('gh', 1, false, '')).toBe('gh exited with code 1.');
  });
});

describe('ghArgs', () => {
  it('passes strings with -f and numbers with -F', () => {
    expect(ghArgs('query{x}', { owner: 'acme', number: 19504 })).toEqual(['api', 'graphql', '-f', 'query=query{x}', '-f', 'owner=acme', '-F', 'number=19504']);
  });
});
