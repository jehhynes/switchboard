import { parseConfig } from '@volant/shared/routes/settingsRoutes';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { getAt } from '../../fields.js';
import { type Answer, CHECK_DELAY_MS, settings } from '../../settings.js';
import { EditorState } from '../../settingsModel.js';
import { sourceFields, sourceTitle } from '../sources.js';
import { config } from '../../test/settingsConfig.js';

describe('source fields', () => {
  it('uses a plugin’s declared label and typed fields, skipping malformed descriptions', () => {
    const state = new EditorState(parseConfig(config({ sources: { helpdesk: { kind: 'forum' } } }, {
      sourceLabels: { forum: 'Community' },
      sourceFields: { forum: [null, { key: 'bad', label: 'Bad', type: 'object' }, { key: 'userId', label: 'User', type: 'text', help: 'Your ID' }, { key: 'limit', label: 'Limit', type: 'integer', default: 20, advanced: true }, { key: 'enabled', label: 'Enabled', type: 'boolean', default: true }, { key: 'names', label: 'Names', type: 'list' }, { key: 'bin', label: 'Program', type: 'path', default: 'forum' }, { key: 'mode', label: 'Mode', type: 'select', default: 'quiet', options: ['quiet', 'loud'] }] },
    })));
    expect(sourceTitle(state, 'helpdesk')).toBe('helpdesk (Community)');
    const sections = sourceFields(state, 'helpdesk');
    expect(sections.map(section => section.heading)).toEqual(['Connection', 'Work', 'Advanced']);
    expect(sections[0]!.fields.map(field => [field.path, field.kind])).toEqual([['sources.helpdesk.userId', 'text'], ['sources.helpdesk.enabled', 'boolean'], ['sources.helpdesk.names', 'list'], ['sources.helpdesk.bin', 'text'], ['sources.helpdesk.mode', 'select']]);
    expect(sections[0]!.fields[1]!.fallback).toBe(true);
    // A plugin's path and select draw as a provider's do.
    expect(sections[0]!.fields[3]).toMatchObject({ placeholder: 'forum' });
    expect(sections[0]!.fields[4]).toMatchObject({ placeholder: 'quiet', options: [{ value: 'quiet', label: 'quiet' }, { value: 'loud', label: 'loud' }] });
    // Advanced holds the rarely changed kind, then the plugin's advanced fields.
    expect(sections[2]!.fields.map(field => field.path)).toEqual(['sources.helpdesk.kind', 'sources.helpdesk.limit']);
    expect(sections[2]!.fields[1]).toMatchObject({ path: 'sources.helpdesk.limit', kind: 'integer', placeholder: '20' });
  });

  it("draws GitHub's and Zoho's fields from the declarations the server sends, with no table of its own", () => {
    const state = new EditorState(parseConfig(config({ sources: { github: {}, zoho: {} } })));
    const github = sourceFields(state, 'github').flatMap(section => section.fields);
    const zoho = sourceFields(state, 'zoho').flatMap(section => section.fields);
    const field = (fields: typeof github, path: string) => fields.find(one => one.path === path);

    // A hint stands in for the default; a declared default shows as Default: <value>, a checkbox's state or a list's lines.
    expect(field(github, 'sources.github.repo')).toMatchObject({ kind: 'text', hint: 'e.g. owner/name' });
    expect(field(github, 'sources.github.repo')!.placeholder).toBeUndefined();
    expect(field(github, 'sources.github.maxPages')).toMatchObject({ kind: 'integer', placeholder: '5' });
    expect(field(github, 'sources.github.maxPages')!.hint).toBeUndefined();
    expect(field(github, 'sources.github.requireAssignee')!.fallback).toBe(true);
    expect(field(github, 'sources.github.includeClosed')!.fallback).toBe(false);
    expect(field(zoho, 'sources.zoho.historyFields')!.listDefault).toEqual(['Status', 'Case Owner', 'Team']);
    // GitHub's labels are a map, which only settings.json sets.
    expect(github.some(one => one.path.startsWith('sources.github.labels'))).toBe(false);

    const bare = new EditorState(parseConfig(config({ sources: { github: {} } }, { sourceFields: {} })));

    expect(sourceFields(bare, 'github').map(section => section.heading)).toEqual(['Work', 'Advanced']);
  });

  it("offers the keys every source has, and the listed repositories for one whose tickets name none, with each folder as its tooltip", () => {
    const value = { repos: [{ name: 'acme/app', folder: 'D:/git/app' }, { name: 'help', folder: 'D:/git/help' }], sources: { github: {}, zoho: { repository: 'gone' } } };
    const state = new EditorState(parseConfig(config(value, { namesRepository: { github: true, zoho: false } })));
    const paths = (name: string) => sourceFields(state, name).flatMap(section => section.fields.map(field => field.path));

    expect(sourceFields(state, 'github').flatMap(section => section.fields.map(field => field.label))).toEqual(expect.arrayContaining(['Kind', 'Ignored folders to show', 'Poll every', 'Namespace', 'Triage playbook', 'Worktree setup prompt']));
    // GitHub's tickets name their repository, so it takes none.
    expect(paths('github')).not.toContain('sources.github.repository');
    expect(sourceFields(state, 'zoho').find(section => section.heading === 'Work')!.fields[0]).toMatchObject({
      path: 'sources.zoho.repository',
      kind: 'select',
      options: [{ value: '', label: 'None' }, { value: 'acme/app', label: 'acme/app', title: 'D:/git/app' }, { value: 'help', label: 'help', title: 'D:/git/help' }, { value: 'gone', label: 'gone (missing)' }],
    });
    // A paired device reads no repos in settings.json, so it offers the server's list.
    const remote = new EditorState(parseConfig(config({ sources: { zoho: {} } }, { repos: [{ name: 'help', folder: 'D:/git/help' }] })), false);

    expect(sourceFields(remote, 'zoho').find(section => section.heading === 'Work')!.fields[0]!.options).toEqual([{ value: '', label: 'None' }, { value: 'help', label: 'help', title: 'D:/git/help' }]);
  });

  it("draws a plugin's choice labels, the choice that leaves its key unset, and its unit", () => {
    const state = new EditorState(parseConfig(config({ sources: { helpdesk: { kind: 'forum' } } }, {
      sourceFields: { forum: [{ key: 'mode', label: 'Mode', type: 'select', options: ['quiet', 'loud'], optionLabels: { '': 'Not set', quiet: 'Quiet' } }, { key: 'wait', label: 'Wait', type: 'integer', default: 30, min: 10, unit: 'min' }] },
    })));
    const fields = sourceFields(state, 'helpdesk')[0]!.fields;

    expect(fields[0]!.options).toEqual([{ value: '', label: 'Not set' }, { value: 'quiet', label: 'Quiet' }, { value: 'loud', label: 'loud' }]);
    expect(fields[1]).toMatchObject({ kind: 'integer', placeholder: '30', unit: 'min' });
  });

  it('offers configurable Zoho scope and pool fields with no organization defaults', () => {
    const state = new EditorState(parseConfig(config({ sources: { zoho: {} } })));
    const fields = sourceFields(state, 'zoho').flatMap(section => section.fields);
    expect(fields.map(field => field.path)).toEqual(expect.arrayContaining(['sources.zoho.tokenCommand', 'sources.zoho.scopeField', 'sources.zoho.scopeValue', 'sources.zoho.poolTeams', 'sources.zoho.scopeHistoryField', 'sources.zoho.contextFields', 'sources.zoho.historyFields']));
    expect(fields.some(field => field.path.includes('escalation'))).toBe(false);
    expect(fields.find(field => field.path === 'sources.zoho.automationAgentIds')!.listDefault).toBeUndefined();
    expect(fields.find(field => field.path === 'sources.zoho.tokenCommand')!.placeholder).toBeUndefined();
  });
});

describe('Settings sources', () => {
  let host: HTMLElement;
  let posts: Array<{ name: string; body: Record<string, unknown> }>;
  let answers: Record<string, Answer | ((body: Record<string, unknown>) => Answer)>;
  const file = {
    sessions: { installHooks: false },
    sources: { github: { repo: 'o/r', logins: ['me'], requireAssignee: false }, personal: { kind: 'github', repo: 'me/p' } },
    playbooks: { 'dev:triage': { description: 'T', kind: 'triage', template: 'x' }, 'dev:build': { description: 'B', template: 'y' } },
  };

  beforeEach(() => {
    // A desktop's width, whose navigation opens a group under its entry; the phone's drill-down has tests of its own.
    window.innerWidth = 1280;
    vi.useFakeTimers();
    posts = [];
    answers = { 'page-settings-read': { status: 200, body: config(file, { enabled: { github: true }, namesRepository: { github: true, personal: true } }) }, 'page-settings-check': { status: 200, body: { issues: [] } } };
    host = document.createElement('div');
    document.body.replaceChildren(host);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const open = async () => {
    const ended = new AbortController();

    onTestFinished(() => ended.abort());

    const pane = settings(host, {
      signal: ended.signal,
      post: async (name, body) => {
        posts.push({ name, body });
        const answer = answers[name];
        return typeof answer === 'function' ? answer(body) : (answer ?? { status: 404, body: {} });
      },
    });

    pane.open();
    await vi.advanceTimersByTimeAsync(0);
    return pane;
  };
  const texts = (selector: string) => [...host.querySelectorAll(selector)].map((node) => node.textContent);
  const headings = () => [...host.querySelectorAll('.settings-section-heading')].map((node) => (node.querySelector('.settings-toggle-label') ?? node).textContent);
  const entry = (label: string) => {
    const find = () => [...host.querySelectorAll<HTMLButtonElement>('.settings-nav-entry')].find((one) => one.querySelector('.settings-nav-label')?.textContent === label);

    // A group's entries show once it is open: the lists' groups first, then a namespace's, which opens its table.
    for (const selector of ['.settings-nav-entry.group[aria-expanded="false"]:not([data-page])', '.settings-nav-entry.group[aria-expanded="false"]']) {
      let closed: HTMLButtonElement | null;

      while (find() === undefined && (closed = host.querySelector<HTMLButtonElement>(selector)) !== null) {
        closed.click();
      }
    }

    return find()!;
  };
  const control = <T extends HTMLElement>(path: string) => host.querySelector<T>(`[data-path="${path}"] input, [data-path="${path}"] select, [data-path="${path}"] textarea`)!;
  const settle = () => vi.advanceTimersByTimeAsync(0);

  it("lists the sources in file order under Sources, noting one that is off, then New <kind> source for each kind without one and New source", async () => {
    await open();

    const sources = host.querySelector<HTMLButtonElement>('.settings-nav-entry[data-key="sources"]')!;

    // Closed, Sources counts its sources, leaving out the Add entries.
    expect(sources.querySelector('.settings-nav-count')?.textContent).toBe('2');
    sources.click();
    await settle();
    expect(texts('.settings-nav-children[aria-label="Sources"] .settings-nav-label')).toEqual(['GitHub', 'personal (GitHub)', '+ New Zoho Desk source', '+ New Forum source', '+ New source']);
    expect(entry('GitHub').querySelector('.settings-nav-note')).toBeNull();
    expect(entry('personal (GitHub)').querySelector('.settings-nav-note')?.textContent).toBe('Off');
  });

  it("draws a source page: its kind's Connection fields, the Work fields, and a collapsed Advanced with Kind first, and the triage playbooks to choose", async () => {
    await open();
    entry('GitHub').click();
    await settle();

    expect(host.querySelector('.settings-page-title h2')?.textContent).toBe('GitHub');
    expect(headings()).toEqual(['Connection', 'Work', 'Advanced']);
    expect(texts('.settings-section:not(.advanced) .settings-caption :is(label, .settings-switch-label)')).toEqual(['Repository', 'Logins', 'Require assignee', 'Wait for blockers', 'Include closed issues', 'Project owner', 'Project number', 'Status field', 'Assigned statuses', 'Namespace', 'Triage playbook', 'Worktree setup prompt', 'Ignored folders to show', 'Poll every']);
    expect(host.querySelector('.settings-toggle-summary')?.textContent).toBe('Kind, Roles file, Branch pattern, gh path, Page limit');
    host.querySelector<HTMLButtonElement>('.settings-toggle')!.click();
    await settle();
    expect([...control<HTMLSelectElement>('sources.github.kind').options].map((one) => one.textContent)).toEqual(['Same as the name (github)', 'GitHub', 'Zoho Desk', 'Forum']);
    expect([...control<HTMLSelectElement>('sources.github.triagePlaybook').options].map((one) => one.value)).toEqual(['', 'dev:triage']);
    expect([...control<HTMLSelectElement>('sources.github.namespace').options].map((one) => one.value)).toEqual(['', 'dev']);
    expect(control<HTMLTextAreaElement>('sources.github.logins').value).toBe('me');
    expect(control<HTMLInputElement>('sources.github.requireAssignee').checked).toBe(false);
    expect(control<HTMLInputElement>('sources.github.waitForBlockers').checked).toBe(false);
    expect([...host.querySelectorAll('.settings-buttons button')]).toEqual([]);
    // A removal comes at the page's end, in the danger style.
    expect([...host.querySelectorAll('.settings-page-end button.danger')].map((one) => one.textContent)).toEqual(['Remove source']);
  });

  it("drops the old plugin's keys when the kind changes and draws the new kind's fields", async () => {
    await open();
    entry('personal (GitHub)').click();
    await settle();
    host.querySelector<HTMLButtonElement>('.settings-toggle')!.click();
    await settle();

    const kind = control<HTMLSelectElement>('sources.personal.kind');

    kind.value = 'zoho';
    kind.dispatchEvent(new Event('change', { bubbles: true }));
    await settle();
    expect(host.querySelector('.settings-page-title h2')?.textContent).toBe('personal (Zoho Desk)');
    expect(headings()).toEqual(['Connection', 'Work', 'Advanced']);
    expect(host.querySelector('[data-path="sources.personal.orgId"]')).not.toBeNull();
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect((posts.at(-1)!.body['settings'] as { sources: unknown }).sources).toEqual({ github: file.sources.github, personal: { kind: 'zoho' } });
    expect(entry('personal (Zoho Desk)').querySelector('.settings-dirty')).not.toBeNull();
  });

  it('adds a source of a missing kind, removes a source to Sessions, and shows a source error on its field and its page', async () => {
    answers['page-settings-check'] = (body) => ({ status: 200, body: { issues: getAt(body['settings'] as never, 'sources.zoho') === undefined ? [] : [{ path: 'sources.zoho.orgId', message: 'sources.zoho.orgId must be set to the Desk organization ID, as a string.', scope: 'source' }] } });
    await open();

    entry('+ New Zoho Desk source').click();
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(host.querySelector('.settings-page-title h2')?.textContent).toBe('Zoho Desk');
    expect(host.querySelector('[data-path="sources.zoho.orgId"] .settings-field-error')?.textContent).toBe('sources.zoho.orgId must be set to the Desk organization ID, as a string.');
    expect(entry('Zoho Desk').querySelector('.settings-errors')).not.toBeNull();
    expect(entry('Zoho Desk').querySelector('.settings-nav-note')?.textContent).toBe('Off');
    expect(host.querySelector('.settings-page > .settings-error')).toBeNull();

    host.querySelector<HTMLButtonElement>('.settings-page-end button')!.click();
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(host.querySelector('.settings-page-title h2')?.textContent).toBe('Sessions');
    expect(texts('.settings-nav-entry .settings-nav-label')).toContain('+ New Zoho Desk source');
    expect(host.querySelector('.settings-bar')).toBeNull();

    entry('GitHub').click();
    await settle();
    host.querySelector<HTMLButtonElement>('.settings-page-end button')!.click();
    await settle();
    expect(texts('.settings-nav-children[aria-label="Sources"] .settings-nav-label')).toEqual(['personal (GitHub)', '+ New GitHub source', '+ New Zoho Desk source', '+ New Forum source', '+ New source']);
    // Sources, closed, carries the unsaved mark of the source removed from it.
    host.querySelector<HTMLButtonElement>('.settings-nav-entry[data-key="sources"]')!.click();
    await settle();
    expect(host.querySelector('.settings-nav-entry[data-key="sources"] .settings-dirty')).not.toBeNull();
    expect(host.querySelector('.settings-status')?.textContent).toBe('Unsaved changes');
  });

  it("shows a source error on the field at the path the check gives, though its text names another", async () => {
    answers['page-settings-check'] = { status: 200, body: { issues: [{ path: 'sources.github.logins', message: 'sources.github.repo has no such login.', scope: 'source' }] } };
    await open();

    entry('GitHub').click();
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(host.querySelector('[data-path="sources.github.logins"] .settings-field-error')?.textContent).toBe('sources.github.repo has no such login.');
    expect(host.querySelector('[data-path="sources.github.repo"] .settings-field-error')).toBeNull();
    expect(entry('GitHub').querySelector('.settings-errors')).not.toBeNull();
  });

  it('New source asks for a kind and a name, refuses an invalid or taken name on Create, and adds an entry of that kind', async () => {
    await open();
    entry('+ New source').click();
    await settle();

    expect(host.querySelector('.settings-page-title h2')?.textContent).toBe('New source');
    expect([...host.querySelectorAll<HTMLOptionElement>('#settings-new-kind option')].map((one) => one.value)).toEqual(['github', 'zoho', 'forum']);
    expect(host.querySelector('[data-path="new-name"] .settings-field-error')).toBeNull();

    const create = () => [...host.querySelectorAll<HTMLButtonElement>('.settings-buttons button')].find((one) => one.textContent === 'Create')!.click();
    const name = (text: string) => {
      const box = host.querySelector<HTMLInputElement>('#settings-new-name')!;

      box.value = text;
      box.dispatchEvent(new Event('input', { bubbles: true }));
    };

    create();
    await settle();
    expect(host.querySelector('[data-path="new-name"] .settings-field-error')?.textContent).toBe('The name must be lowercase letters, digits and hyphens.');
    name('personal');
    expect(host.querySelector('[data-path="new-name"] .settings-field-error')?.textContent).toBe('A source named personal already exists.');
    name('adhoc');
    expect(host.querySelector('[data-path="new-name"] .settings-field-error')?.textContent).toBe("adhoc names Volant Code's own tickets; choose another name.");
    name('widgets-dashboard');
    expect(host.querySelector('.settings-bar')).toBeNull();

    const kind = host.querySelector<HTMLSelectElement>('#settings-new-kind')!;

    kind.value = 'forum';
    kind.dispatchEvent(new Event('change', { bubbles: true }));
    create();
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(host.querySelector('.settings-page-title h2')?.textContent).toBe('widgets-dashboard (Forum)');
    expect((posts.at(-1)!.body['settings'] as { sources: Record<string, unknown> }).sources['widgets-dashboard']).toEqual({ kind: 'forum' });
  });
});
