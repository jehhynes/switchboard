import { describe, expect, it } from 'vitest';
import { isPlaybookName, parsePlaybook, parsePlaybooks } from '../playbook.js';
import type { Playbook, TaskPlaybook, TriagePlaybook } from '../playbook.js';
import { PROVIDERS, STUB_PROVIDERS } from '../../providers/test/providers.js';

describe('parsePlaybook', () => {
  it('reads every key', () => {
    const entry = {
      description: 'Defect: research it',
      autoStart: true,
      requiresWorktree: true,
      provider: 'codex',
      permissionMode: 'plan',
      model: 'opus',
      workdir: 'repoRoot',
      reports: ['worktree', 'done'],
      returnOf: ['support:how-to'],
      focus: 'pr',
      template: 'Research {{ticket.sourceKey}}.\n',
    };

    expect(parsePlaybook('support:defect', entry, PROVIDERS)).toEqual({
      playbook: {
        name: 'support:defect',
        description: 'Defect: research it',
        kind: 'task',
        autoStart: true,
        requiresWorktree: true,
        provider: 'codex',
        permissionMode: 'plan',
        model: 'opus',
        workdir: 'repoRoot',
        reports: ['done', 'worktree'],
        approvalSends: false,
        returnOf: ['support:how-to'],
        focus: 'pr',
        template: 'Research {{ticket.sourceKey}}.\n',
      },
    });
  });

  it('applies defaults, and reads null as unset', () => {
    expect(parsePlaybook('support:defect', { description: 'Defect', model: null, permissionMode: null, template: 'Research.' }, PROVIDERS)).toEqual({
      playbook: {
        name: 'support:defect',
        description: 'Defect',
        kind: 'task',
        autoStart: false,
        requiresWorktree: false,
        provider: null,
        permissionMode: null,
        model: null,
        workdir: 'worktree',
        reports: [],
        approvalSends: false,
        returnOf: [],
        focus: null,
        template: 'Research.',
      },
    });
    expect(parsePlaybook('triage:github', { description: 'Triage', kind: 'triage', template: 'Classify.' }, PROVIDERS)).toEqual({
      playbook: { name: 'triage:github', description: 'Triage', kind: 'triage', rates: false, template: 'Classify.' },
    });
  });

  it('loads a triage playbook that sets keys only a task playbook uses, without them', () => {
    const entry = { description: 'Triage', kind: 'triage', autoStart: true, requiresWorktree: true, provider: 'codex', permissionMode: 'plan', model: 'opus', workdir: 'repoRoot', template: 'Classify.' };

    expect(parsePlaybook('triage:github', entry, PROVIDERS)).toEqual({ playbook: { name: 'triage:github', description: 'Triage', kind: 'triage', rates: false, template: 'Classify.' }, warnings: expect.any(Array) });
  });

  it('lets no field of one kind be set or read on the other', () => {
    const task: TaskPlaybook = {
      name: 'dev:develop',
      description: 'Develop',
      kind: 'task',
      autoStart: false,
      requiresWorktree: false,
      provider: null,
      permissionMode: null,
      model: null,
      workdir: 'worktree',
      reports: [],
      approvalSends: false,
      returnOf: [],
      focus: null,
      template: 'Develop.',
    };
    // @ts-expect-error rates is a triage playbook's field.
    const rated: Playbook = { name: 'dev:develop', description: 'Develop', kind: 'task', autoStart: false, requiresWorktree: false, provider: null, permissionMode: null, model: null, workdir: 'worktree', reports: [], approvalSends: false, returnOf: [], focus: null, template: 'Develop.', rates: true };
    // @ts-expect-error reports is a task playbook's field.
    const reporting: TriagePlaybook = { name: 'triage:github', description: 'Triage', kind: 'triage', rates: false, template: 'Classify.', reports: [] };
    const focusOf = (playbook: Playbook) =>
      // @ts-expect-error focus is read only once the playbook is known to be a task playbook.
      playbook.focus;

    expect([task.kind, rated.kind, reporting.kind, focusOf(task)]).toEqual(['task', 'task', 'triage', null]);
  });

  it('reads an empty model as unset', () => {
    const result = parsePlaybook('dev:x', { description: 'x', model: '', template: 'body' }, PROVIDERS);

    expect(result).toMatchObject({ playbook: { model: null } });
  });

  it('reads approvalSends beside the approval report, and rates on a triage playbook', () => {
    const sends = parsePlaybook('dev:review-pr', { description: 'x', reports: ['approval'], approvalSends: true, template: 'body' }, PROVIDERS);
    const rates = parsePlaybook('triage:zoho', { description: 'x', kind: 'triage', rates: true, template: 'body' }, PROVIDERS);

    expect(sends).toMatchObject({ playbook: { reports: ['approval'], approvalSends: true } });
    expect(rates).toMatchObject({ playbook: { rates: true } });
  });

  it('reads returnOf as distinct playbook names', () => {
    const result = parsePlaybook('dev:qa-failure', { description: 'x', returnOf: ['dev:qa-question', 'dev:develop', 'dev:qa-question'], template: 'body' }, PROVIDERS);

    expect(result).toMatchObject({ playbook: { returnOf: ['dev:qa-question', 'dev:develop'] } });
  });

  it.each([
    ['a bad name', 'Dev:x', { description: 'x', template: 'body' }, 'Namespace and name must be lowercase letters, digits and hyphens.', null],
    ['a name without a namespace', 'triage', { description: 'x', template: 'body' }, 'Namespace and name must be lowercase letters, digits and hyphens.', null],
    ['an entry that is not an object', 'dev:x', 'body', 'A playbook must be an object.', null],
    ['an array entry', 'dev:x', [], 'A playbook must be an object.', null],
    ['unknown keys', 'dev:x', { description: 'x', auto: true, color: 'red', template: 'body' }, 'Unknown keys: auto, color.', null],
    ['no description', 'dev:x', { template: 'body' }, 'description is required.', 'description'],
    ['an empty description', 'dev:x', { description: '', template: 'body' }, 'description is required.', 'description'],
    ['a two-line description', 'dev:x', { description: 'a\nb', template: 'body' }, 'description must be one line.', 'description'],
    ['a description that is not a string', 'dev:x', { description: 3, template: 'body' }, 'description must be a string.', 'description'],
    ['a bad kind', 'dev:x', { description: 'x', kind: 'setup', template: 'body' }, 'kind must be task or triage.', 'kind'],
    ['a string autoStart', 'dev:x', { description: 'x', autoStart: 'true', template: 'body' }, 'autoStart must be true or false.', 'autoStart'],
    ['a numeric requiresWorktree', 'dev:x', { description: 'x', requiresWorktree: 1, template: 'body' }, 'requiresWorktree must be true or false.', 'requiresWorktree'],
    ['a bad approvalSends', 'dev:x', { description: 'x', reports: ['approval'], approvalSends: 'yes', template: 'body' }, 'approvalSends must be true or false.', 'approvalSends'],
    ['approvalSends without the approval report', 'dev:x', { description: 'x', reports: ['done'], approvalSends: true, template: 'body' }, 'approvalSends applies only to a playbook whose reports include approval.', 'approvalSends'],
    ['a bad permissionMode', 'dev:x', { description: 'x', permissionMode: 'yolo', template: 'body' }, 'permissionMode must be one of acceptEdits, auto, bypassPermissions, manual, dontAsk, plan.', 'permissionMode'],
    ['a bad provider', 'dev:x', { description: 'x', provider: 'gemini', template: 'body' }, 'provider must be one of claude, codex.', 'provider'],
    ['a Codex playbook in a mode that needs a person', 'dev:x', { description: 'x', provider: 'codex', permissionMode: 'acceptEdits', template: 'body' }, "A Codex playbook's permissionMode must be one of auto, plan, dontAsk, bypassPermissions.", null],
    ['a bad workdir', 'dev:x', { description: 'x', workdir: 'home', template: 'body' }, 'workdir must be worktree or repoRoot.', 'workdir'],
    ['reports as a comma-separated string', 'dev:x', { description: 'x', reports: 'done, approval', template: 'body' }, 'reports must be a list of strings.', 'reports'],
    ['a report that is not a string', 'dev:x', { description: 'x', reports: ['done', 1], template: 'body' }, 'reports must be a list of strings.', 'reports'],
    ['an unknown report', 'dev:x', { description: 'x', reports: ['done', 'stage', 'blocked'], template: 'body' }, 'reports can list done, approval, worktree, playbook, not stage, blocked.', 'reports'],
    ['the withdrawn paste report (PRD R60)', 'dev:x', { description: 'x', reports: ['approval', 'paste'], template: 'body' }, 'reports can list done, approval, worktree, playbook, not paste.', 'reports'],
    ['reports on a triage playbook', 'dev:x', { description: 'x', kind: 'triage', reports: ['done'], template: 'body' }, 'reports applies only to a task playbook.', 'reports'],
    ['a bad rates', 'dev:x', { description: 'x', kind: 'triage', rates: 'yes', template: 'body' }, 'rates must be true or false.', 'rates'],
    ['rates on a task playbook', 'dev:x', { description: 'x', rates: true, template: 'body' }, 'rates applies only to a triage playbook.', 'rates'],
    ['returnOf as a string', 'dev:x', { description: 'x', returnOf: 'dev:y', template: 'body' }, 'returnOf must be a list of strings.', 'returnOf'],
    ['a returnOf entry that is not a playbook name', 'dev:x', { description: 'x', returnOf: ['dev:ok', 'review'], template: 'body' }, 'returnOf must list other playbook names, not review.', 'returnOf'],
    ['a returnOf entry naming the playbook itself', 'dev:x', { description: 'x', returnOf: ['dev:x'], template: 'body' }, 'returnOf must list other playbook names, not dev:x.', 'returnOf'],
    ['returnOf on a triage playbook', 'dev:x', { description: 'x', kind: 'triage', returnOf: ['dev:y'], template: 'body' }, 'returnOf applies only to a task playbook.', 'returnOf'],
    ['an unknown focus', 'dev:x', { description: 'x', focus: 'comment', template: 'body' }, 'focus must be one of ticket, pr.', 'focus'],
    ['a focus that is not a string', 'dev:x', { description: 'x', focus: true, template: 'body' }, 'focus must be a string.', 'focus'],
    ['focus on a triage playbook', 'dev:x', { description: 'x', kind: 'triage', focus: 'ticket', template: 'body' }, 'focus applies only to a task playbook.', 'focus'],
    ['no template', 'dev:x', { description: 'x' }, 'The prompt template is empty.', 'template'],
    ['a blank template', 'dev:x', { description: 'x', template: '  \n' }, 'The prompt template is empty.', 'template'],
    ['a template that is not a string', 'dev:x', { description: 'x', template: ['a'] }, 'template must be a string.', 'template'],
  ])('refuses %s, naming the key at fault where there is one', (_case, name, entry, error, key) => {
    expect(parsePlaybook(name, entry, PROVIDERS)).toEqual(key === null ? { error } : { error, key });
  });
});

describe('parsePlaybook with sessions.provider', () => {
  it("checks the mode of a playbook that names no agent against sessions.provider's agent, and leaves a triage playbook alone", () => {
    expect(parsePlaybook('dev:x', { description: 'x', permissionMode: 'acceptEdits', template: 'body' }, PROVIDERS, 'codex')).toEqual({
      error: 'sessions.provider runs this playbook in Codex, whose permissionMode must be one of auto, plan, dontAsk, bypassPermissions.',
    });
    expect('playbook' in parsePlaybook('dev:x', { description: 'x', provider: 'claude', permissionMode: 'acceptEdits', template: 'body' }, PROVIDERS, 'codex')).toBe(true);
    expect('playbook' in parsePlaybook('dev:x', { description: 'x', permissionMode: 'acceptEdits', template: 'body' }, PROVIDERS, 'claude')).toBe(true);
    expect(parsePlaybooks({ 'dev:x': { description: 'x', permissionMode: 'manual', template: 'body' } }, PROVIDERS, 'codex').errors).toHaveLength(1);
  });
});

describe('parsePlaybook with registered providers', () => {
  it('takes the providers and modes they declare, and checks a task playbook’s mode against the provider it runs in', () => {
    const parse = (entry: Record<string, unknown>, defaultProvider?: string) => parsePlaybook('dev:x', { description: 'x', template: 'body', ...entry }, STUB_PROVIDERS, defaultProvider);

    expect(parse({ provider: 'claude' })).toEqual({ error: 'provider must be one of acme, beta.', key: 'provider' });
    expect(parse({ permissionMode: 'plan' })).toEqual({ error: 'permissionMode must be one of careful, bold.', key: 'permissionMode' });
    expect(parse({ provider: 'beta', permissionMode: 'bold' })).toEqual({ error: "A Beta playbook's permissionMode must be one of careful." });
    expect(parse({ permissionMode: 'bold' }, 'beta')).toEqual({ error: 'sessions.provider runs this playbook in Beta, whose permissionMode must be one of careful.' });
    expect(parse({ permissionMode: 'bold' })).toMatchObject({ playbook: { provider: null, permissionMode: 'bold' } });
    expect(parse({ kind: 'triage', provider: 'beta', permissionMode: 'bold' })).toEqual({ playbook: { name: 'dev:x', description: 'x', kind: 'triage', rates: false, template: 'body' }, warnings: expect.any(Array) });
    expect(parsePlaybooks({ 'dev:x': { description: 'x', permissionMode: 'bold', template: 'body' } }, STUB_PROVIDERS, 'beta').errors).toHaveLength(1);
  });
});

describe('parsePlaybooks', () => {
  it('reads each entry sorted by name, and leaves out invalid ones with their errors', () => {
    const { playbooks, errors } = parsePlaybooks({
      'support:defect': { description: 'Defect', template: 'Research.' },
      'dev:qa-failure': { description: 'QA failed', autoStart: true, template: '/address-feedback' },
      'dev:broken': { description: 'x' },
      'dev:Upper': { description: 'x', template: 'body' },
    }, PROVIDERS);

    expect([...playbooks.keys()]).toEqual(['dev:qa-failure', 'support:defect']);
    expect(playbooks.get('dev:qa-failure')).toMatchObject({ autoStart: true });
    expect(errors).toEqual([
      { name: 'dev:Upper', error: 'Namespace and name must be lowercase letters, digits and hyphens.' },
      { name: 'dev:broken', error: 'The prompt template is empty.' },
    ]);
  });

  it('treats a missing playbooks key as none', () => {
    expect(parsePlaybooks(undefined, PROVIDERS)).toEqual({ playbooks: new Map(), errors: [], warnings: [] });
  });
});

describe('isPlaybookName', () => {
  it('takes namespace:name in lowercase letters, digits and hyphens', () => {
    expect(['dev:develop', 'support:how-to', '1:2'].map(isPlaybookName)).toEqual([true, true, true]);
    expect(['dev', 'dev:', ':x', 'Dev:x', 'dev:x:y', 'dev:-x', '../x:y', 'dev:x.md'].map(isPlaybookName)).toEqual([false, false, false, false, false, false, false, false]);
  });
});
