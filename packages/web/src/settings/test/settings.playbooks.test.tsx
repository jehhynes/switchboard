import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHECK_DELAY_MS, settings } from '../settings.js';
import { getAt } from '../settingsModel.js';
import { providerSettings } from './providerSettings.js';

type Answer = { status: number; body: Record<string, unknown> };

const config = (value: unknown, patch: Record<string, unknown> = {}) => ({
  settings: { path: 'C:/home/.switchboard/settings.json', version: 'v1', value, error: null },
  providerSettings: providerSettings({ claude: ['default', 'auto', 'plan', 'bypassPermissions'], codex: ['default', 'bypassPermissions'] }),
  providers: ['claude', 'codex'],
  providerLabels: { claude: 'Claude', codex: 'Codex' },
  templateVariables: ['ticket.title'],
  sourceKinds: ['github', 'zoho', 'forum'],
  inUse: {},
  enabled: {},
  configDir: 'C:/home/.switchboard',
  ...patch,
});

describe('Settings playbooks (architecture.md § Web page)', () => {
  let host: HTMLElement;
  let posts: Array<{ name: string; body: Record<string, unknown> }>;
  let answers: Record<string, Answer | ((body: Record<string, unknown>) => Answer)>;
  const file = {
    sessions: { installHooks: false, provider: 'claude', codex: { permissionMode: 'default' } },
    playbooks: {
      'dev:build': { description: 'Build it', autoStart: true, requiresWorktree: false, reports: ['done', 'approval'], approvalSends: true, template: 'Build {{ticket.title}}.' },
      'dev:triage': { description: 'Sort', kind: 'triage', rates: true, template: 'Classify.' },
      'ops:broken': { description: 'B', color: 'red' },
    },
  };

  beforeEach(() => {
    // A desktop's width, whose navigation opens a group under its entry; the phone's drill-down has tests of its own.
    window.innerWidth = 1280;
    vi.useFakeTimers();
    posts = [];
    answers = { 'page-settings-read': { status: 200, body: config(file, { inUse: { 'dev:build': 2 } }) }, 'page-settings-check': { status: 200, body: { issues: [] } } };
    host = document.createElement('div');
    document.body.replaceChildren(host);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const open = async () => {
    const pane = settings(host, {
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
  const checked = () => posts.filter((one) => one.name === 'page-settings-check').at(-1)!.body['settings'] as { playbooks: Record<string, unknown> };
  const pick = (path: string, value: string) => {
    const box = control<HTMLSelectElement>(path);

    box.value = value;
    box.dispatchEvent(new Event('change', { bubbles: true }));
  };

  it('nests each namespace with its playbooks under Playbooks, then New playbook, marking an entry it cannot read on every group around it', async () => {
    await open();

    // Playbooks starts closed under Work, counting its playbooks and carrying the error mark of the one it cannot read.
    const playbooks = host.querySelector<HTMLButtonElement>('.settings-nav-entry[data-key="playbooks"]')!;

    expect(texts('.settings-nav-heading')).toEqual(['Work', 'App']);
    expect(playbooks.getAttribute('aria-expanded')).toBe('false');
    expect(playbooks.querySelector('.settings-nav-count')?.textContent).toBe('3');
    expect(playbooks.querySelector('.settings-errors')).not.toBeNull();
    expect(host.querySelector('[data-key="playbook:dev:build"]')).toBeNull();
    playbooks.click();
    await settle();
    expect(playbooks.getAttribute('aria-expanded')).toBe('true');
    expect(texts('.settings-nav-children[aria-label="Playbooks"] > .settings-nav-entry .settings-nav-label')).toEqual(['dev', 'ops', '+ New playbook']);
    // A namespace opens its table and its playbooks under it; pressed again there, it closes and the table stays.
    entry('dev').click();
    await settle();
    expect(host.querySelector('.settings-page-title h2')?.textContent).toBe('dev playbooks');
    expect(texts('.settings-nav-children[aria-label="dev"] .settings-nav-label')).toEqual(['build', 'triage']);
    expect(entry('dev').classList.contains('current')).toBe(true);
    entry('dev').click();
    await settle();
    expect(host.querySelector('.settings-nav-children[aria-label="dev"]')).toBeNull();
    expect(host.querySelector('.settings-page-title h2')?.textContent).toBe('dev playbooks');
    expect(entry('broken').querySelector('.settings-errors')).not.toBeNull();
    expect(entry('ops').querySelector('.settings-errors')).not.toBeNull();
    expect(entry('build').querySelector('.settings-errors')).toBeNull();

    entry('broken').click();
    await settle();
    expect(texts('.settings-page > .settings-error')).toEqual(['Unknown keys: color.']);
    expect(host.querySelector('.settings-page .settings-message')?.textContent).toBe('Fix this entry in settings.json in an editor, or delete it.');
  });

  it("shows a Codex playbook's sessions setting as auto when settings.json sets no Codex mode, and keeps a playbook's own mode", async () => {
    answers['page-settings-read'] = { status: 200, body: config({ sessions: { provider: 'codex' }, playbooks: { 'dev:build': { description: 'Build it', template: 'Build.' }, 'dev:gh': { description: 'Uses gh', permissionMode: 'bypassPermissions', template: 'Ship.' } } }, {}) };
    await open();

    entry('build').click();
    await settle();
    expect(control<HTMLSelectElement>('permissionMode').options[0]!.textContent).toBe('From Sessions: auto');
    expect(control<HTMLSelectElement>('permissionMode').value).toBe('');

    entry('gh').click();
    await settle();
    expect(control<HTMLSelectElement>('permissionMode').value).toBe('bypassPermissions');
  });

  it("draws a task playbook's page: Start and Reports rows, Approve sends while Approval is on, the agent's modes, and the template's variables", async () => {
    await open();
    entry('build').click();
    await settle();

    expect(host.querySelector('.settings-page-title h2')?.textContent).toBe('dev:build');
    // Start and Reports are sections of switch rows, each with its description; Kind, Return of and Focus page wait under Advanced.
    expect([...host.querySelectorAll('.settings-section-heading')].map((node) => (node.querySelector('.settings-toggle-label') ?? node).textContent)).toEqual(['About', 'Start', 'Reports', 'Run as', 'Prompt', 'Advanced']);
    expect(texts('.settings-caption > :is(label, span):not(.settings-help)')).toEqual(['Description', 'Start automatically', 'Needs a worktree', 'Done', 'Approval', 'Worktree', 'Playbook', 'Paste', 'Approve sends the work', 'Agent', 'Permission mode', 'Model', 'Working directory', 'Prompt']);
    expect(host.querySelector('.settings-toggle-summary')?.textContent).toBe('Kind, Return of, Focus page');
    expect(host.querySelector('.settings-check')).toBeNull();
    expect([...host.querySelectorAll('input[role="switch"]')].map((one) => one.id)).toEqual(['settings-field-autoStart', 'settings-field-requiresWorktree', 'settings-field-reports_done', 'settings-field-reports_approval', 'settings-field-reports_worktree', 'settings-field-reports_playbook', 'settings-field-reports_paste', 'settings-field-approvalSends']);
    expect(host.querySelector('[data-path="reports.paste"] .settings-help')?.textContent).toBe('The session can name drafted texts, such as a customer reply, that Copy puts on the clipboard on its approval row.');
    expect([...control<HTMLSelectElement>('permissionMode').options].map((one) => one.textContent)).toEqual(['From Sessions: auto', 'default', 'auto', 'plan', 'bypassPermissions']);
    expect(control<HTMLInputElement>('model').placeholder).toBe('From Sessions: Claude’s default');
    expect(host.querySelector('[data-path="template"] .settings-help')?.textContent).toBe('Variables: {{ticket.title}}. Switchboard adds the commands for the checked reports, with stage and link.');

    // Codex offers its own modes and its sessions setting.
    pick('provider', 'codex');
    await settle();
    expect([...control<HTMLSelectElement>('permissionMode').options].map((one) => one.textContent)).toEqual(['From Sessions: default', 'default', 'bypassPermissions']);

    // Unchecking Approval drops Approve sends with it.
    host.querySelector<HTMLInputElement>('#settings-field-reports_approval')!.click();
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(host.querySelector('[data-path="approvalSends"]')).toBeNull();
    expect(checked().playbooks['dev:build']).toEqual({ description: 'Build it', autoStart: true, requiresWorktree: false, reports: ['done'], provider: 'codex', template: 'Build {{ticket.title}}.' });
    expect(entry('build').querySelector('.settings-dirty')).not.toBeNull();
    expect(entry('dev').querySelector('.settings-dirty')).not.toBeNull();

    // Undoing every edit restores the entry as the file has it, so it is no longer unsaved.
    host.querySelector<HTMLInputElement>('#settings-field-reports_approval')!.click();
    await settle();
    host.querySelector<HTMLInputElement>('#settings-field-approvalSends')!.click();
    pick('provider', '');
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(checked().playbooks['dev:build']).toEqual(file.playbooks['dev:build']);
    expect(entry('build').querySelector('.settings-dirty')).toBeNull();
    expect(host.querySelector('.settings-bar')).toBeNull();
  });

  it("shows a triage playbook's few fields, and changing the kind to triage keeps only the description and prompt", async () => {
    await open();
    entry('triage').click();
    await settle();
    expect(texts('.settings-caption > :is(label, span):not(.settings-help)')).toEqual(['Description', 'Rates importance', 'Classifier instructions']);

    entry('build').click();
    await settle();
    host.querySelector<HTMLButtonElement>('.settings-toggle')!.click();
    await settle();
    pick('kind', 'triage');
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    // The server ignores a triage playbook's task keys and warns of each, so the draft writes none.
    expect(checked().playbooks['dev:build']).toEqual({ description: 'Build it', kind: 'triage', template: 'Build {{ticket.title}}.' });
  });

  it("drops a triage playbook's task keys when its page edits it, and changes a kind the server does not know with the Kind field", async () => {
    answers['page-settings-read'] = {
      status: 200,
      body: config({ playbooks: { 'dev:sort': { description: 'Sort', kind: 'triage', autoStart: true, provider: 'codex', template: 'Classify.' }, 'dev:odd': { description: 'Odd', kind: 'other', template: 'Do.' } } }),
    };
    await open();
    entry('sort').click();
    await settle();
    expect(texts('.settings-caption > :is(label, span):not(.settings-help)')).toEqual(['Description', 'Rates importance', 'Classifier instructions']);
    control<HTMLInputElement>('rates').click();
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(checked().playbooks['dev:sort']).toEqual({ description: 'Sort', kind: 'triage', rates: true, template: 'Classify.' });

    entry('odd').click();
    await settle();
    host.querySelector<HTMLButtonElement>('.settings-toggle')!.click();
    await settle();
    // The Kind field shows the kind as written; the page draws only the fields every playbook has.
    expect(control<HTMLSelectElement>('kind').value).toBe('other');
    expect(host.querySelector('[data-path="autoStart"]')).toBeNull();
    pick('kind', 'task');
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(checked().playbooks['dev:odd']).toEqual({ description: 'Odd', autoStart: false, requiresWorktree: false, template: 'Do.' });
  });

  it('shows a field emptied by a change of kind as empty, not as typed before, on New playbook', async () => {
    await open();
    entry('Playbooks').click();
    await settle();
    host.querySelector<HTMLButtonElement>('.settings-nav-entry[data-key="new-playbook"]')!.click();
    await settle();
    host.querySelector<HTMLButtonElement>('.settings-toggle')!.click();
    await settle();
    const model = control<HTMLInputElement>('model');

    model.value = 'opus';
    model.dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    pick('kind', 'triage');
    await settle();
    pick('kind', 'task');
    await settle();
    expect(control<HTMLInputElement>('model').value).toBe('');
  });

  it('places a playbook error on the field it names and the template, and the rest at the top of its page', async () => {
    const issue = (key: string, message: string) => ({ path: `playbooks.dev:build${key}`, message: `playbooks.dev:build: ${message}`, scope: 'playbook' });

    answers['page-settings-check'] = { status: 200, body: { issues: [issue('.reports', 'reports must list known reports.'), issue('.template', 'Unknown template variable: nope.'), issue('', 'Something else.')] } };
    await open();
    entry('build').click();
    await settle();

    expect(host.querySelector('[data-path="template"] .settings-field-error')?.textContent).toBe('Unknown template variable: nope.');
    // An error that starts with no field's key, such as one about the reports, shows at the top of the page.
    expect(texts('.settings-page > .settings-error')).toEqual(['reports must list known reports.', 'Something else.']);
    expect(host.querySelectorAll('[data-path^="reports."] .settings-field-error')).toHaveLength(0);
    expect(entry('Sessions').querySelector('.settings-errors')).toBeNull();
  });

  it("edits a namespace's playbooks in a table: Start, Reports with Sends only beside Approval, Repo root and Rates, with each row's dot and errors", async () => {
    answers['page-settings-check'] = (body) => ({ status: 200, body: { issues: getAt(body['settings'] as never, 'playbooks.dev:triage.rates') === undefined ? [{ path: 'playbooks.dev:triage.rates', message: 'playbooks.dev:triage: rates is off.', scope: 'playbook' }] : [] } });
    await open();
    entry('dev').click();
    await settle();

    expect(host.querySelector('.settings-page-title h2')?.textContent).toBe('dev playbooks');
    expect(texts('.settings-table thead tr:first-child th')).toEqual(['', 'Start', 'Reports', '']);
    expect(texts('.settings-table thead tr:last-child th')).toEqual(['Name', 'Auto', 'Needs worktree', 'Done', 'Approval', 'Sends', 'Worktree', 'Playbook', 'Paste', 'Repo root', 'Rates']);

    const row = (name: string) => host.querySelector(`tbody[data-playbook="${name}"]`)!;
    const box = (name: string, label: string) => row(name).querySelector<HTMLInputElement>(`input[aria-label$=": ${label}"]`);

    expect(box('dev:triage', 'Auto')).toBeNull();
    expect(box('dev:build', 'Rates')).toBeNull();
    expect(box('dev:build', 'Sends')!.checked).toBe(true);

    box('dev:build', 'Approval')!.click();
    await settle();
    expect(box('dev:build', 'Sends')!.checked).toBe(false);
    expect(box('dev:build', 'Sends')!.disabled).toBe(true);
    box('dev:build', 'Repo root')!.click();
    box('dev:triage', 'Rates')!.click();
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(checked().playbooks['dev:build']).toMatchObject({ reports: ['done'], workdir: 'repoRoot' });
    expect(row('dev:build').querySelector('.settings-dirty')).not.toBeNull();
    expect(row('dev:triage').querySelector('.settings-field-error')?.textContent).toBe('rates is off.');

    row('dev:triage').querySelector<HTMLButtonElement>('button.link')!.click();
    await settle();
    expect(host.querySelector('.settings-page-title h2')?.textContent).toBe('dev:triage');
  });

  it('New playbook takes a namespace and a name, keeps its fields out of the file until Create, and Delete asks naming the open work items', async () => {
    await open();
    entry('+ New playbook').click();
    await settle();

    const type = (selector: string, text: string) => {
      const field = host.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector)!;

      field.value = text;
      field.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const press = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find((one) => one.textContent?.trim() === label)!.click();

    type('[data-path="description"] input', 'Review it');
    expect(host.querySelector('.settings-bar')).toBeNull();
    press('Create');
    await settle();
    expect(host.querySelector('[data-path="new-name"] .settings-field-error')?.textContent).toBe('Namespace and name must be lowercase letters, digits and hyphens.');
    type('#settings-new-namespace', 'dev');
    type('#settings-new-name', 'build');
    expect(host.querySelector('[data-path="new-name"] .settings-field-error')?.textContent).toBe('A playbook named dev:build already exists.');
    type('#settings-new-name', 'review');
    press('Create');
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(host.querySelector('.settings-page-title h2')?.textContent).toBe('dev:review');
    expect(checked().playbooks['dev:review']).toEqual({ description: 'Review it', autoStart: false, requiresWorktree: false, template: '' });

    entry('build').click();
    await settle();
    press('Remove playbook');
    await settle();
    expect(host.querySelector('.settings-ask .dialog-title')?.textContent).toBe('Remove playbook dev:build?');
    expect(host.querySelector('.settings-ask .dialog-detail')?.textContent).toBe('2 open work items use it. Save removes it from settings.json.');
    press('Cancel');
    await settle();
    expect(host.querySelector('.settings-page-title h2')?.textContent).toBe('dev:build');
    expect(document.activeElement?.textContent).toBe('Remove playbook');
    press('Remove playbook');
    await settle();
    [...host.querySelectorAll<HTMLButtonElement>('.settings-ask button')].find((one) => one.textContent === 'Remove')!.click();
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(host.querySelector('.settings-page-title h2')?.textContent).toBe('Sessions');
    expect(document.activeElement).toBe(host.querySelector('.settings-page-title h2'));
    expect('dev:build' in checked().playbooks).toBe(false);
  });
});
