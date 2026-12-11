import type { Issue } from '@volant/shared/routes/settingsRoutes';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { CHECK_DELAY_MS, settings } from '../../settings.js';
import { providerSettings } from '../../test/providerSettings.js';

type Answer = { status: number; body: Record<string, unknown> };

const REPOS = [
  { name: 'acme/app', folder: 'D:/git/app' },
  { name: 'notes', folder: 'D:/notes' },
];

const config = (value: unknown, patch: Record<string, unknown> = {}) => ({
  settings: { path: 'C:/home/.volant/settings.json', version: 'v1', value, error: null },
  providerSettings: providerSettings({ claude: ['default', 'auto'], codex: ['default'] }),
  providers: ['claude', 'codex'],
  providerLabels: { claude: 'Claude', codex: 'Codex' },
  templateVariables: ['ticket.title'],
  sourceKinds: ['github', 'zoho'],
  inUse: {},
  enabled: {},
  configDir: 'C:/home/.volant',
  repos: REPOS,
  ...patch,
});

describe('Settings › Repositories', () => {
  let host: HTMLElement;
  let posts: Array<{ name: string; body: Record<string, unknown> }>;
  const file = {
    repos: REPOS,
    schedules: { nightly: { playbook: 'ops:clean', repo: 'notes' } },
    playbooks: { 'ops:clean': { description: 'Clean', template: 'x' } },
  };

  beforeEach(() => {
    window.innerWidth = 1280;
    vi.useFakeTimers();
    posts = [];
    host = document.createElement('div');
    document.body.replaceChildren(host);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const open = async (options: { errors?: (settings: unknown) => Issue[]; local?: boolean; value?: unknown } = {}) => {
    const answers: Record<string, Answer | ((body: Record<string, unknown>) => Answer)> = {
      'page-settings-read': { status: 200, body: config(options.value ?? file) },
      'page-settings-check': (body) => ({ status: 200, body: { issues: options.errors?.(body['settings']) ?? [] } }),
    };
    const ended = new AbortController();

    onTestFinished(() => ended.abort());

    const pane = settings(host, {
      signal: ended.signal,
      local: () => options.local ?? true,
      post: async (name, body) => {
        posts.push({ name, body });
        const answer = answers[name];
        return typeof answer === 'function' ? answer(body) : (answer ?? { status: 404, body: {} });
      },
    });

    pane.open();
    await vi.advanceTimersByTimeAsync(0);
    host.querySelector<HTMLButtonElement>('.settings-nav-entry[data-page="repos"]')!.click();
    await vi.advanceTimersByTimeAsync(0);
    return pane;
  };
  const texts = (selector: string) => [...host.querySelectorAll(selector)].map((node) => node.textContent);
  const inputs = () => [...host.querySelectorAll<HTMLInputElement>('.settings-row.repo input')];
  const checked = () => posts.filter((one) => one.name === 'page-settings-check').at(-1)!.body['settings'] as { repos?: unknown; primaryRepo?: unknown };
  const primary = () => host.querySelector<HTMLSelectElement>('[data-path="primaryRepo"] select');
  const press = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find((one) => one.textContent?.trim() === label)!.click();
  const type = (box: HTMLInputElement, text: string) => {
    box.value = text;
    box.dispatchEvent(new Event('input', { bubbles: true }));
  };

  it('comes first under Work and lists each repository with its name and folder to edit, add and remove', async () => {
    await open();

    expect(texts('.settings-nav-entry .settings-nav-label')[0]).toBe('Repositories');
    expect(host.querySelector('.settings-page-title h2')?.textContent).toBe('Repositories');
    expect(inputs().map((box) => box.value)).toEqual(['acme/app', 'D:/git/app', 'notes', 'D:/notes']);

    type(inputs()[3]!, 'E:/notes');
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(checked().repos).toEqual([REPOS[0], { name: 'notes', folder: 'E:/notes' }]);
    expect(host.querySelector('.settings-nav-entry[data-page="repos"] .settings-dirty')).not.toBeNull();

    press('Add repository');
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(checked().repos).toEqual([REPOS[0], { name: 'notes', folder: 'E:/notes' }, { name: '', folder: '' }]);

    host.querySelector<HTMLButtonElement>('[aria-label="Remove acme/app"]')!.click();
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(checked().repos).toEqual([{ name: 'notes', folder: 'E:/notes' }, { name: '', folder: '' }]);
  });

  it("shows each entry's errors under its row, and an error of the whole list at the page's top", async () => {
    await open({
      errors: () => [
        { path: 'repos[1].folder', message: "repos[1].folder: D:/notes is not a git checkout's top folder.", scope: 'file' },
        { path: 'repos', message: 'repos must be a list of repositories, each with a name and a folder.', scope: 'file' },
      ],
    });
    type(inputs()[0]!, 'acme/app2');
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);

    expect(texts('.settings-row.repo[data-path="repos[1]"] .settings-field-error')).toEqual(["repos[1].folder: D:/notes is not a git checkout's top folder."]);
    expect(texts('.settings-row.repo[data-path="repos[0]"] .settings-field-error')).toEqual([]);
    expect(texts('.settings-error')).toEqual(['repos must be a list of repositories, each with a name and a folder. Fix it in settings.json: C:/home/.volant/settings.json']);
    expect(host.querySelector('.settings-nav-entry[data-page="repos"] .settings-errors')).not.toBeNull();
  });

  it('says to add the first repository when none is listed, and leaves the file as it was when the one added is removed', async () => {
    await open({ value: {} });

    expect(texts('.settings-card .settings-help')).toEqual(['No repositories yet. Add each repository sessions run in.']);
    press('Add repository');
    await vi.advanceTimersByTimeAsync(0);
    host.querySelector<HTMLButtonElement>('[aria-label="Remove repository 1"]')!.click();
    await vi.advanceTimersByTimeAsync(0);
    expect(host.querySelector('.settings-nav-entry[data-page="repos"] .settings-dirty')).toBeNull();
  });

  it('shows the repositories read-only on a paired device, which changes them on the computer that runs Volant Code', async () => {
    await open({ local: false, value: { schedules: file.schedules } });

    expect(inputs()).toEqual([]);
    expect(texts('.settings-row.repo:not(.heading) > span')).toEqual(['acme/app', 'D:/git/app', 'notes', 'D:/notes']);
    expect(texts('.settings-note')).toEqual(['Change repositories on the computer that runs Volant Code.']);
    expect(texts('.settings-buttons button')).toEqual([]);
  });

  it('offers the listed repositories as the primary repository, and checks the one chosen', async () => {
    await open();

    expect([...primary()!.options].map((one) => [one.value, one.textContent, one.title])).toEqual([['', 'None', ''], ['acme/app', 'acme/app', 'D:/git/app'], ['notes', 'notes', 'D:/notes']]);
    expect(primary()!.value).toBe('');

    primary()!.value = 'acme/app';
    primary()!.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(checked().primaryRepo).toBe('acme/app');
    expect(host.querySelector('.settings-nav-entry[data-page="repos"] .settings-dirty')).not.toBeNull();

    primary()!.value = '';
    primary()!.dispatchEvent(new Event('change', { bubbles: true }));
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);
    expect(checked()).not.toHaveProperty('primaryRepo');
  });

  it('keeps a primary repository the list lacks, marked missing, with its error on the field', async () => {
    await open({ value: { ...file, primaryRepo: 'acme/gone' }, errors: () => [{ path: 'primaryRepo', message: 'primaryRepo names acme/gone, which is not in Settings › Repositories.', scope: 'file' }] });
    type(inputs()[0]!, 'acme/app2');
    await vi.advanceTimersByTimeAsync(CHECK_DELAY_MS);

    expect(primary()!.selectedOptions[0]?.textContent).toBe('acme/gone (missing)');
    expect(texts('[data-path="primaryRepo"] .settings-field-error')).toEqual(['primaryRepo names acme/gone, which is not in Settings › Repositories.']);
  });

  it('lets a paired device choose the primary repository from the repositories the server lists', async () => {
    await open({ local: false, value: { primaryRepo: 'notes' } });

    expect(primary()!.value).toBe('notes');
    expect([...primary()!.options].map((one) => one.value)).toEqual(['', 'acme/app', 'notes']);
  });

  it("offers the listed repositories as a schedule's required Repository", async () => {
    await open();
    host.querySelector<HTMLButtonElement>('.settings-nav-entry[data-key="schedules"]')!.click();
    await vi.advanceTimersByTimeAsync(0);
    [...host.querySelectorAll<HTMLButtonElement>('.settings-nav-entry')].find((one) => one.textContent?.includes('nightly'))!.click();
    await vi.advanceTimersByTimeAsync(0);

    const select = host.querySelector<HTMLSelectElement>('[data-path="schedules.nightly.repo"] select')!;

    expect([...select.options].map((one) => [one.value, one.title])).toEqual([['', ''], ['acme/app', 'D:/git/app'], ['notes', 'D:/notes']]);
    expect(select.value).toBe('notes');
    expect(host.querySelector('[data-path="schedules.nightly.repo"] .settings-required')).not.toBeNull();
  });
});
