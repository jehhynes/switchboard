import qrcode from 'qrcode-generator';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { getAt } from '../fields.js';
import { type Answer, CHECK_DELAY_MS, settings } from '../settings.js';
import { config, issue } from './settingsConfig.js';

/** Whether an SVG's dark squares are the modules of a QR code of `text`, at any error correction level and centred in any quiet zone. */
const encodes = (svg: SVGElement, text: string): boolean => {
  const size = Number(svg.getAttribute('viewBox')!.split(' ')[2]);
  const dark = new Set([...svg.querySelector('path')!.getAttribute('d')!.matchAll(/M(\d+) (\d+)h1v1h-1z/g)].map(([, x, y]) => `${x},${y}`));

  return (['L', 'M', 'Q', 'H'] as const).some((level) => {
    const qr = qrcode(0, level);

    qr.addData(text);
    qr.make();

    const count = qr.getModuleCount();
    const quiet = (size - count) / 2;
    const expected = new Set<string>();

    for (let row = 0; row < count; row++) {
      for (let col = 0; col < count; col++) {
        if (qr.isDark(row, col)) {
          expected.add(`${col + quiet},${row + quiet}`);
        }
      }
    }

    return quiet >= 0 && expected.size === dark.size && [...expected].every((one) => dark.has(one));
  });
};

describe('Settings on the web page', () => {
  let host: HTMLElement;
  let posts: Array<{ name: string; body: Record<string, unknown> }>;
  let answers: Record<string, Answer | ((body: Record<string, unknown>) => Answer)>;

  beforeEach(() => {
    // A desktop's width, whose navigation opens a group under its entry; the phone's drill-down has tests of its own.
    window.innerWidth = 1280;
    vi.useFakeTimers();
    posts = [];
    answers = { 'page-settings-read': { status: 200, body: config({ sessions: { installHooks: false } }) }, 'page-settings-check': { status: 200, body: { issues: [] } }, 'page-devices': { status: 200, body: { devices: [] } } };
    host = document.createElement('div');
    document.body.replaceChildren(host);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const start = (local = true) => {
    const closed = vi.fn();
    const post = vi.fn(async (name: string, body: Record<string, unknown>) => {
      posts.push({ name, body });

      const answer = answers[name];

      return typeof answer === 'function' ? answer(body) : (answer ?? { status: 404, body: { error: 'not found' } });
    });
    const ended = new AbortController();

    onTestFinished(() => ended.abort());

    const pane = settings(host, {
      signal: ended.signal, post, closed, local: () => local });

    return { pane, closed, end: () => ended.abort() };
  };
  const settle = async (ms = 0) => {
    await vi.advanceTimersByTimeAsync(ms);
  };
  const opened = async (local = true) => {
    const started = start(local);

    started.pane.open();
    await settle();
    return started;
  };
  const field = <T extends HTMLElement>(path: string) => host.querySelector<T>(`[data-path="${path}"] input, [data-path="${path}"] select, [data-path="${path}"] textarea`)!;
  const type = (path: string, text: string) => {
    const box = field<HTMLInputElement>(path);

    box.value = text;
    box.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const texts = (selector: string) => [...host.querySelectorAll(selector)].map((node) => node.textContent);
  const headings = () => [...host.querySelectorAll('.settings-section-heading')].map((node) => (node.querySelector('.settings-toggle-label') ?? node).textContent);
  const button = (label: string) => [...host.querySelectorAll<HTMLButtonElement>('button')].find((one) => one.textContent?.trim() === label)!;
  const buttonIn = (selector: string, label: string) => [...host.querySelectorAll<HTMLButtonElement>(`${selector} button`)].find((one) => one.textContent?.trim() === label)!;
  const named = (name: string) => posts.filter((one) => one.name === name);
  const go = async (page: string) => {
    host.querySelector<HTMLButtonElement>(`.settings-nav-entry[data-key="${page}"]`)!.click();
    await settle();
  };

  it('reads settings.json and opens on Sessions: the categories, its sections in order with a line under the title, and no bar', async () => {
    await opened();

    expect(named('page-settings-read')).toHaveLength(1);
    expect(texts('.settings-nav-heading')).toEqual(['Work', 'App']);
    expect(texts('.settings-nav-entry .settings-nav-label')).toEqual(['Repositories', 'Sessions', 'Triage', 'Sources', 'Playbooks', 'Schedules', 'Alerts and display', 'Appearance', 'Devices', 'Advanced']);
    expect(texts('.settings-nav-entry.group[aria-expanded="false"] .settings-nav-label')).toEqual(['Sources', 'Playbooks', 'Schedules']);
    expect(host.querySelector('.settings-nav-entry.current')?.textContent).toContain('Sessions');
    expect(host.querySelector('.settings-page-title h2')?.textContent).toBe('Sessions');
    expect(host.querySelector('.settings-lede')?.textContent).toBe('How playbook and ad-hoc sessions run. A playbook can set its own agent, model and permission mode.');
    expect(headings()).toEqual(['All agents', 'Claude', 'Codex']);
    expect(texts('.settings-caption :is(label, .settings-switch-label)')).toEqual(['Default agent', 'Session concurrency', 'Auto-start', 'Model', 'Permission mode', 'Model', 'Permission mode']);
    // A clean file has nothing to say, so the bar and its Save and Discard do not show.
    expect(host.querySelector('.settings-bar')).toBeNull();
    expect(button('Save')).toBeUndefined();
    // An empty field says what applies: a default as Default, a description of it as itself; a select shows its default choice.
    expect(field<HTMLInputElement>('sessions.concurrency').placeholder).toBe('Default: 2');
    expect(field<HTMLInputElement>('sessions.model').placeholder).toBe("Claude's default");
    expect(field<HTMLSelectElement>('sessions.provider').value).toBe('claude');
    expect([...field<HTMLSelectElement>('sessions.provider').options].map((option) => option.textContent)).toEqual(['Claude', 'Codex']);
    expect(field<HTMLSelectElement>('sessions.codex.permissionMode').value).toBe('auto');
    expect(host.querySelector('[data-path^="dock."]')).toBeNull();
  });

  it("draws Triage, Alerts and display, Appearance, Devices and Advanced, each with its sections, and settings.json's path only on Advanced", async () => {
    await opened();

    const shown = async (page: string) => {
      await go(page);
      return { title: host.querySelector('.settings-page-title h2')?.textContent, headings: headings(), labels: texts('.settings-section:not(.advanced) .settings-caption :is(label, .settings-switch-label)') };
    };

    expect(await shown('triage')).toEqual({ title: 'Triage', headings: ['Classifier', 'Advanced'], labels: ['Model', 'Triage concurrency'] });
    expect(host.querySelector('.settings-toggle-summary')?.textContent).toBe('Triage timeout');
    host.querySelector<HTMLButtonElement>('.settings-toggle')!.click();
    await settle();
    // A number's unit follows it rather than sitting in its label.
    expect(host.querySelector('[data-path="triage.timeoutSeconds"] .settings-unit')?.textContent).toBe('s');
    expect(await shown('display')).toEqual({ title: 'Alerts and display', headings: ['Notifications', 'Conversations', 'Embedded browser'], labels: ['Show alerts in', 'Alert sound', 'Show message times and notes', 'Collapse reply details', 'Hold to talk (experimental)', 'Embedded browser tabs'] });
    expect(host.querySelector('[data-path="alerts.needsYouSound"] .settings-help')?.textContent).toBe('A short sound when another work item starts needing you.');
    expect([...field<HTMLSelectElement>('alerts.surface').options].map((option) => option.textContent)).toEqual(['Installed app, else a notification', 'Any open page, else a notification', 'Notifications only']);
    expect(await shown('appearance')).toEqual({ title: 'Appearance', headings: ['Light', 'Dark'], labels: ['Dim', 'Blur', 'Dim', 'Blur'] });
    expect(host.querySelector('.settings-lede')?.textContent).toBe('The background image behind the pages for each colour scheme, on every device.');
    expect(await shown('devices')).toEqual({ title: 'Devices', headings: ['Paired devices', 'Remote access', 'Advanced'], labels: ['Tailscale'] });
    expect(host.querySelector('.settings-toggle-summary')?.textContent).toBe('Allowed hosts, Allowed logins');
    expect(await shown('advanced')).toEqual({ title: 'Advanced', headings: ['Experiments', 'Programs', 'Settings file'], labels: ['Code Mode', 'Claude Code path', 'Codex path', 'Node.js path', 'Install hooks'] });
    // Install hooks shows the file's false over its default true.
    expect(field<HTMLInputElement>('sessions.installHooks').checked).toBe(false);
    // The server keeps the config folder outside settings.json, so Advanced names it and how to change it, without a warning's colour.
    expect(texts('[data-key="settings-file"] .settings-file')).toEqual(['C:/home/.volant/settings.json']);
    expect(texts('[data-key="settings-config-folder"] .settings-help')).toEqual(['C:/home/.volant', 'Change it with server.js config set configDir <folder>; Settings then reads the new folder.']);
    expect(host.querySelector('.settings-note')).toBeNull();
    await go('sessions');
    expect(host.querySelector('.settings-file')).toBeNull();
  });

  it('keeps each moved setting on its settings.json key: an edit on its new page drafts the same key, and marks that page alone', async () => {
    await opened();

    const moved: Array<[page: string, path: string, input: string | boolean, value: unknown]> = [
      ['sessions', 'sessions.provider', 'codex', 'codex'],
      ['sessions', 'sessions.concurrency', '3', 3],
      ['sessions', 'sessions.model', 'opus', 'opus'],
      ['sessions', 'sessions.permissionMode', 'plan', 'plan'],
      ['sessions', 'sessions.codex.model', 'gpt', 'gpt'],
      ['sessions', 'sessions.codex.permissionMode', 'bypassPermissions', 'bypassPermissions'],
      ['triage', 'triage.model', 'haiku', 'haiku'],
      ['triage', 'triage.concurrency', '4', 4],
      ['triage', 'triage.timeoutSeconds', '60', 60],
      ['display', 'alerts.surface', 'system', 'system'],
      ['display', 'alerts.needsYouSound', false, false],
      ['display', 'web.foldReplyDetails', true, true],
      ['display', 'web.holdToTalk', true, true],
      ['display', 'web.iframeBrowser', true, true],
      ['devices', 'web.tailscale', true, true],
      ['devices', 'web.allowedHosts', 'pc.tail.ts.net', ['pc.tail.ts.net']],
      ['devices', 'web.allowedLogins', 'a@b.c', ['a@b.c']],
      ['advanced', 'sessions.codeMode', true, true],
      ['advanced', 'sessions.claudePath', 'C:/claude', 'C:/claude'],
      ['advanced', 'sessions.codexPath', 'C:/codex', 'C:/codex'],
      ['advanced', 'sessions.nodePath', 'C:/node', 'C:/node'],
      ['advanced', 'sessions.installHooks', true, true],
    ];

    for (const [page, path, input, value] of moved) {
      await go(page);

      // Advanced sections are opened to reach their fields.
      for (const toggle of host.querySelectorAll<HTMLButtonElement>('.settings-toggle[aria-expanded="false"]')) {
        toggle.click();
      }

      await settle();

      const control = field<HTMLInputElement & HTMLSelectElement>(path);

      if (typeof input === 'boolean') {
        control.click();
      } else {
        control.value = input;
        control.dispatchEvent(new Event(control.tagName === 'SELECT' ? 'change' : 'input', { bubbles: true }));
      }

      await settle(CHECK_DELAY_MS);
      expect(getAt(named('page-settings-check').at(-1)!.body['settings'] as never, path), path).toEqual(value);
      // Only the page that shows the key is marked, though Sessions, Devices and Advanced share their settings.json objects.
      expect(texts('.settings-nav-entry:not(.group):has(.settings-dirty) .settings-nav-label'), path).toEqual([host.querySelector(`.settings-nav-entry[data-key="${page}"] .settings-nav-label`)?.textContent]);
      button('Discard').click();
      await settle();
      start().pane.open();
      await settle();
    }
  });

  it('checks the draft 250 ms after the last edit, shows each error on its field and the page in the navigation, and refuses to save while one stands', async () => {
    answers['page-settings-check'] = (body) => ({ status: 200, body: { issues: getAt(body['settings'] as never, 'sessions.concurrency') === 11 ? [issue('sessions.concurrency', 'sessions.concurrency must be a whole number from 1 to 10.')] : [] } });
    await opened();
    posts = [];

    type('sessions.concurrency', '1');
    type('sessions.concurrency', '11');
    await settle(CHECK_DELAY_MS - 1);
    expect(named('page-settings-check')).toHaveLength(0);
    expect(host.querySelector('.settings-nav-entry .settings-dirty')).not.toBeNull();
    expect(host.querySelector('.settings-status')?.textContent).toBe('Unsaved changes');
    await settle(1);
    expect(named('page-settings-check')).toHaveLength(1);
    expect(named('page-settings-check')[0]!.body['settings']).toEqual({ sessions: { installHooks: false, concurrency: 11 } });
    expect(host.querySelector('[data-path="sessions.concurrency"] .settings-field-error')?.textContent).toBe('sessions.concurrency must be a whole number from 1 to 10.');
    expect(host.querySelector('.settings-nav-entry .settings-errors')).not.toBeNull();
    expect(host.querySelector('.settings-status')?.textContent).toBe('Unsaved changes · 1 error');

    button('Save').click();
    await settle();
    expect(named('page-settings-save')).toHaveLength(0);
    expect(texts('.settings-bar .settings-error')).toEqual(['sessions.concurrency must be a whole number from 1 to 10.']);

    // The next edit drops the bar's errors.
    type('sessions.concurrency', '3');
    expect(host.querySelectorAll('.settings-bar .settings-error')).toHaveLength(0);
  });

  it("shows the check's warnings for ignored playbook keys in the bar, without counting them as errors or blocking a save", async () => {
    const warning = 'playbooks.dev:triage.provider is ignored on a triage playbook and can be removed.';

    answers['page-settings-check'] = (body) => ({ status: 200, body: { issues: getAt(body['settings'] as never, 'playbooks.dev:triage.provider') === undefined ? [] : [{ path: 'playbooks.dev:triage.provider', message: warning, scope: 'warning' }] } });
    answers['page-settings-read'] = { status: 200, body: config({ sessions: { installHooks: false }, playbooks: { 'dev:triage': { kind: 'triage', provider: 'codex' } } }) };
    await opened();

    expect(texts('.settings-bar .settings-warning')).toEqual([warning]);
    expect(host.querySelector('.settings-status')?.textContent).toBe('');
    // Nothing to save, so the bar has no buttons.
    expect(host.querySelector('.settings-bar-buttons')).toBeNull();

    type('sessions.concurrency', '3');
    await settle(CHECK_DELAY_MS);
    expect(texts('.settings-bar .settings-warning')).toEqual([warning]);
    expect(button('Save').disabled).toBe(false);
  });

  it('reads settings.json again while open when the window gets the focus or the page shows again, not while closed, hidden or gone', async () => {
    const { pane, end } = start();
    const reads = async (send: () => void): Promise<number> => {
      const before = named('page-settings-read').length;

      send();
      await settle();
      return named('page-settings-read').length - before;
    };

    expect(await reads(() => window.dispatchEvent(new Event('focus')))).toBe(0);
    pane.open();
    await settle();
    expect(await reads(() => window.dispatchEvent(new Event('focus')))).toBe(1);
    expect(await reads(() => document.dispatchEvent(new Event('visibilitychange')))).toBe(1);

    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');

    expect(await reads(() => document.dispatchEvent(new Event('visibilitychange')))).toBe(0);
    visibility.mockRestore();
    end();
    expect(await reads(() => window.dispatchEvent(new Event('focus')))).toBe(0);
  });

  it("drops the earlier file's warnings when the file changes with no draft and the new file's check fails", async () => {
    const warning = 'playbooks.dev:triage.provider is ignored on a triage playbook and can be removed.';

    answers['page-settings-check'] = { status: 200, body: { issues: [{ path: 'playbooks.dev:triage.provider', message: warning, scope: 'warning' }] } };
    answers['page-settings-read'] = { status: 200, body: config({ sessions: { installHooks: false }, playbooks: { 'dev:triage': { kind: 'triage', provider: 'codex' } } }) };
    const { pane } = await opened();

    expect(texts('.settings-bar .settings-warning')).toEqual([warning]);

    answers['page-settings-check'] = { status: 503, body: { error: 'Volant Code is restarting.' } };
    answers['page-settings-read'] = { status: 200, body: config({ sessions: { installHooks: false }, playbooks: { 'dev:triage': { kind: 'triage' } } }) };
    await pane.reload();
    await settle();

    expect(named('page-settings-check')).toHaveLength(2);
    expect(texts('.settings-bar .settings-warning')).toEqual([]);
  });

  it("drops a check of the earlier file that answers after the file became unreadable", async () => {
    const warning = 'playbooks.dev:triage.provider is ignored on a triage playbook and can be removed.';
    let answerCheck: (answer: Answer) => void = () => {};

    answers['page-settings-read'] = { status: 200, body: config({ sessions: { installHooks: false }, playbooks: { 'dev:triage': { kind: 'triage', provider: 'codex' } } }) };
    answers['page-settings-check'] = () => new Promise<Answer>((resolve) => (answerCheck = resolve)) as never;
    const { pane } = await opened();

    answers['page-settings-read'] = { status: 200, body: config(null, { settings: { path: 'C:/home/.volant/settings.json', version: 'v2', value: null, error: 'settings.json is not valid JSON.' } }) };
    await pane.reload();
    answerCheck({ status: 200, body: { issues: [{ path: 'playbooks.dev:triage.provider', message: warning, scope: 'warning' }] } });
    await settle();

    expect(named('page-settings-check')).toHaveLength(1);
    expect(texts('.settings-warning')).not.toContain(warning);
  });

  it('edits remote access on Devices: the Tailscale switch and, under Advanced, the allowed hosts and logins, one per line, each error on its list', async () => {
    answers['page-settings-check'] = (body) => ({ status: 200, body: { issues: (getAt(body['settings'] as never, 'web.allowedHosts') as string[] | undefined)?.includes('https://pc') === true ? [issue('web.allowedHosts', 'web.allowedHosts must be a list of host names such as pc.tailnet.ts.net, without a port.')] : [] } });
    await opened();
    await go('devices');
    host.querySelector<HTMLButtonElement>('.settings-toggle')!.click();
    await settle();

    expect(field<HTMLInputElement>('web.tailscale').checked).toBe(false);
    expect(field<HTMLTextAreaElement>('web.allowedHosts').value).toBe('');
    field<HTMLInputElement>('web.tailscale').click();
    type('web.allowedHosts', 'pc.tail.ts.net\nhttps://pc');
    type('web.allowedLogins', ' Alex@Example.com \n\n');
    await settle(CHECK_DELAY_MS);
    expect(named('page-settings-check').at(-1)!.body['settings']).toEqual({ sessions: { installHooks: false }, web: { tailscale: true, allowedHosts: ['pc.tail.ts.net', 'https://pc'], allowedLogins: ['Alex@Example.com'] } });
    expect(host.querySelector('[data-path="web.allowedHosts"] .settings-field-error')?.textContent).toBe('web.allowedHosts must be a list of host names such as pc.tailnet.ts.net, without a port.');

    // Emptying a list removes its key.
    type('web.allowedHosts', '');
    await settle(CHECK_DELAY_MS);
    expect(named('page-settings-check').at(-1)!.body['settings']).toEqual({ sessions: { installHooks: false }, web: { tailscale: true, allowedLogins: ['Alex@Example.com'] } });
  });

  it('lists the paired devices on Devices once it shows, signs one out, and pairs a device with a QR code and code, showing a refusal', async () => {
    const now = Date.now();
    const phone = { id: '0123abcd', label: 'Android · Chrome', host: 'pc.tail.ts.net', login: 'alex@example.com', createdAt: now, usedAt: now, current: false };
    const own = { id: '89abcdef', label: 'Windows · Edge', host: null, login: null, createdAt: now, usedAt: now, current: true };

    answers['page-devices'] = { status: 200, body: { devices: [phone, own] } };
    answers['page-pair'] = { status: 409, body: { error: 'Pairing a device needs remote access.' } };
    const { pane } = await opened();

    // The list is read when Devices first shows, not when Settings opens.
    expect(named('page-devices')).toHaveLength(0);
    await go('devices');
    expect(named('page-devices')).toHaveLength(1);
    expect(texts('.settings-devices .device-name')).toEqual(['Android · Chrome', 'Windows · Edge (this browser)']);
    expect(texts('.settings-devices .device-detail').map((text) => text?.split(' · ')[0])).toEqual(['pc.tail.ts.net as alex@example.com', 'This computer']);
    // The list is its own section, before Remote access.
    expect(host.querySelector('.settings-devices')?.closest('.settings-section')?.querySelector('.settings-section-heading')?.textContent).toBe('Paired devices');

    // Each device offers Sign out alone: it has no voice setting of its own.
    expect([...host.querySelectorAll('[data-key="device-89abcdef"] button')].map((one) => one.textContent)).toEqual(['Sign out']);
    expect([...host.querySelectorAll('[data-key="device-0123abcd"] button')].map((one) => one.textContent)).toEqual(['Sign out']);

    // Sign out posts the device's ID and lists the devices again.
    answers['page-device-revoke'] = { status: 200, body: { revoked: 1 } };
    answers['page-devices'] = { status: 200, body: { devices: [own] } };
    buttonIn('[data-key="device-0123abcd"]', 'Sign out').click();
    await settle();
    expect(named('page-device-revoke').map((one) => one.body)).toEqual([{ id: '0123abcd' }]);
    expect(texts('.settings-devices .device-name')).toEqual(['Windows · Edge (this browser)']);

    // A refused pairing shows why, with no code.
    button('Pair a device…').click();
    await settle();
    expect(host.querySelector('.settings-devices .settings-error')?.textContent).toBe('Pairing a device needs remote access.');
    expect(host.querySelector('.settings-devices .pair')).toBeNull();

    const url = 'https://pc.tail.ts.net/page?t=' + 'a'.repeat(64);

    answers['page-pair'] = { status: 200, body: { url, code: 'ABCD-EFGH', host: 'pc.tail.ts.net', expiresAt: now + 5 * 60_000 } };
    button('Pair a device…').click();
    await settle();
    expect(host.querySelector('.settings-devices .settings-error')).toBeNull();
    // The QR code holds the pairing link, sign-in token included.
    expect(encodes(host.querySelector<SVGElement>('.settings-devices .pair-qr')!, url)).toBe(true);
    expect(host.querySelector('.settings-devices .pair-code')?.textContent).toBe('ABCD-EFGH');
    expect(host.querySelector('.settings-devices .pair-address .pair-url')?.textContent).toBe('https://pc.tail.ts.net/');
    expect(host.querySelector('.settings-devices .pair-address button')?.textContent).toBe('Copy');
    const writeText = vi.fn<(text: string) => Promise<void>>().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'));

    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    buttonIn('.settings-devices .pair-address', 'Copy').click();
    await settle();
    expect(writeText).toHaveBeenCalledWith('https://pc.tail.ts.net/');
    expect(host.querySelector('.settings-devices .pair-address button')?.textContent).toBe('Copied');
    // A clipboard the browser refuses says so.
    buttonIn('.settings-devices .pair-address', 'Copied').click();
    await settle();
    Reflect.deleteProperty(navigator, 'clipboard');
    expect(host.querySelector('.settings-devices .pair .dialog-error')?.textContent).toBe('The browser did not allow the clipboard. Select the address and copy it.');
    expect(host.querySelector('.settings-devices .pair-address button')?.textContent).toBe('Copy');
    expect(button('New code')).toBeDefined();
    // Pairing changes nothing in settings.json.
    expect(host.querySelector('.settings-bar')).toBeNull();

    // Closing drops the code; opening Devices again lists the devices again.
    pane.requestClose();
    pane.open();
    await settle();
    expect(named('page-devices')).toHaveLength(4);
    await go('devices');
    expect(named('page-devices')).toHaveLength(5);
    expect(host.querySelector('.settings-devices .pair')).toBeNull();
  });

  it('keeps what was typed in a field while the draft holds its reading, and keeps a key the page has no field for', async () => {
    answers['page-settings-read'] = { status: 200, body: config({ sessions: { installHooks: false }, playbooks: { 'dev:x': { description: 'X', template: 'Do' } } }) };
    await opened();

    type('sessions.concurrency', '3 ');
    await settle(CHECK_DELAY_MS);
    expect(field<HTMLInputElement>('sessions.concurrency').value).toBe('3 ');
    expect(named('page-settings-check').at(-1)!.body['settings']).toEqual({ sessions: { installHooks: false, concurrency: 3 }, playbooks: { 'dev:x': { description: 'X', template: 'Do' } } });

    // Emptying a field removes its key, so the default applies.
    type('sessions.concurrency', '');
    await settle(CHECK_DELAY_MS);
    expect(named('page-settings-check').at(-1)!.body['settings']).toEqual({ sessions: { installHooks: false }, playbooks: { 'dev:x': { description: 'X', template: 'Do' } } });
    expect(host.querySelector('.settings-bar')).toBeNull();
  });

  it('saves the whole draft at the version it started from, reads the file again and closes; Ctrl+S saves and stays open', async () => {
    const { pane, closed } = await opened();

    answers['page-settings-save'] = (body) => {
      answers['page-settings-read'] = { status: 200, body: config(body['value'], { settings: { path: 'C:/home/.volant/settings.json', version: 'v2', value: body['value'], error: null } }) };
      return { status: 200, body: { saved: true, version: 'v2' } };
    };
    await go('advanced');
    field<HTMLInputElement>('sessions.codeMode').click();
    await settle();
    host.querySelector('.settings')!.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }));
    await settle();
    expect(named('page-settings-save')).toEqual([{ name: 'page-settings-save', body: { value: { sessions: { installHooks: false, codeMode: true } }, version: 'v1', configDir: 'C:/home/.volant' } }]);
    expect(pane.isOpen()).toBe(true);
    expect(host.querySelector('.settings-status')?.textContent).toBe('Saved');

    await go('display');
    field<HTMLSelectElement>('alerts.surface').value = 'system';
    field<HTMLSelectElement>('alerts.surface').dispatchEvent(new Event('change', { bubbles: true }));
    expect(host.querySelector('.settings-nav-entry.current .settings-dirty')).not.toBeNull();
    button('Save').click();
    await settle();
    expect(named('page-settings-save').at(-1)!.body).toMatchObject({ value: { sessions: { installHooks: false, codeMode: true }, alerts: { surface: 'system' } }, version: 'v2' });
    expect(pane.isOpen()).toBe(false);
    expect(host.innerHTML).toBe('');
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('shows a refused save in the bar and keeps the draft, and says why Save is off when the file changed on disk', async () => {
    const { pane } = await opened();

    answers['page-settings-save'] = { status: 409, body: { errors: ['settings.json changed on disk after the editor read it. Discard your changes and open Settings again to load it.'] } };
    await go('triage');
    type('triage.model', 'haiku');
    button('Save').click();
    await settle();
    expect(pane.isOpen()).toBe(true);
    expect(texts('.settings-bar .settings-error')).toEqual(['settings.json changed on disk after the editor read it. Discard your changes and open Settings again to load it.']);
    expect(pane.state()?.draft).toEqual({ sessions: { installHooks: false }, triage: { model: 'haiku' } });

    // The page reads the file again when it comes back into view; another version under the draft turns Save off.
    answers['page-settings-read'] = { status: 200, body: config({ sessions: { installHooks: true } }, { settings: { path: 'p', version: 'v9', value: { sessions: { installHooks: true } }, error: null } }) };
    await pane.reload();
    await settle();
    expect(host.querySelector('.settings-warning')?.textContent).toBe('settings.json changed on disk, so your changes cannot be saved. Discard them and open Settings again to load it.');
    expect(button('Save').disabled).toBe(true);
    expect(button('Discard').disabled).toBe(false);
  });

  it("reads settings.json again after a refused save when the config event came while the save ran", async () => {
    const pane = (await opened()).pane;
    let release: (answer: Answer) => void = () => {};

    answers['page-settings-save'] = () => new Promise<Answer>((resolve) => (release = resolve)) as never;
    type('sessions.model', 'opus');
    button('Save').click();
    await settle(CHECK_DELAY_MS);
    expect(named('page-settings-save')).toHaveLength(1);

    const reads = named('page-settings-read').length;

    answers['page-settings-read'] = { status: 200, body: config({ sessions: { installHooks: true } }, { settings: { path: 'p', version: 'v7', value: { sessions: { installHooks: true } }, error: null } }) };
    await pane.reload();
    expect(named('page-settings-read')).toHaveLength(reads);
    release({ status: 409, body: { errors: ['settings.json changed on disk after the editor read it. Discard your changes and open Settings again to load it.'] } });
    await settle();
    expect(named('page-settings-read')).toHaveLength(reads + 1);
    expect(host.querySelector('.settings-warning')?.textContent).toBe('settings.json changed on disk, so your changes cannot be saved. Discard them and open Settings again to load it.');
    expect(button('Save').disabled).toBe(true);
  });

  it('asks before closing over unsaved changes: Keep editing stays, Discard closes without saving, and Escape asks too', async () => {
    const { pane } = await opened();

    type('sessions.model', 'opus');
    host.querySelector<HTMLButtonElement>('.settings-close')!.click();
    await settle();
    expect(host.querySelector('.settings-ask .dialog-title')?.textContent).toBe('Save changes to settings?');
    button('Keep editing').click();
    await settle();
    expect(host.querySelector('.settings-ask')).toBeNull();
    expect(pane.isOpen()).toBe(true);

    host.querySelector('.settings')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await settle();
    expect(host.querySelector('.settings-ask')).not.toBeNull();
    host.querySelector<HTMLButtonElement>('.settings-ask .dialog-button.secondary')!.click();
    await settle();
    expect(pane.isOpen()).toBe(false);
    expect(named('page-settings-save')).toHaveLength(0);

    // Opened again, the file shows without the dropped draft; with no changes, Close closes at once.
    pane.open();
    await settle();
    expect(field<HTMLInputElement>('sessions.model').value).toBe('');
    host.querySelector<HTMLButtonElement>('.settings-close')!.click();
    expect(pane.isOpen()).toBe(false);
  });

  it.each([
    ['Save in the close question', () => {
      host.querySelector<HTMLButtonElement>('.settings-close')!.click();
      host.querySelector<HTMLButtonElement>('.settings-ask .dialog-button.primary')!.click();
    }],
    ['Save in the bar', () => buttonIn('.settings-bar', 'Save').click()],
  ])('stays open with an edit made while Save closes it, from %s', async (_, saveAndClose) => {
    const { pane, closed } = await opened();
    let release: (answer: Answer) => void = () => {};

    answers['page-settings-save'] = (body) => {
      answers['page-settings-read'] = { status: 200, body: config(body['value'], { settings: { path: 'C:/home/.volant/settings.json', version: 'v2', value: body['value'], error: null } }) };
      return new Promise<Answer>((resolve) => (release = resolve)) as never;
    };
    type('sessions.model', 'opus');
    saveAndClose();
    await settle(CHECK_DELAY_MS);
    expect(named('page-settings-save')).toHaveLength(1);

    type('sessions.model', 'sonnet');
    release({ status: 200, body: { saved: true, version: 'v2' } });
    await settle();
    expect(named('page-settings-save')[0]!.body['value']).toEqual({ sessions: { installHooks: false, model: 'opus' } });
    expect(pane.isOpen()).toBe(true);
    expect(closed).not.toHaveBeenCalled();
    expect(pane.state()?.draft).toEqual({ sessions: { installHooks: false, model: 'sonnet' } });
    expect(host.querySelector('.settings-status')?.textContent).toBe('Unsaved changes');

    // Closing again still asks, and its Save writes the edit and closes.
    host.querySelector<HTMLButtonElement>('.settings-close')!.click();
    host.querySelector<HTMLButtonElement>('.settings-ask .dialog-button.primary')!.click();
    await settle(CHECK_DELAY_MS);
    expect(named('page-settings-save').at(-1)!.body).toMatchObject({ value: { sessions: { installHooks: false, model: 'sonnet' } }, version: 'v2' });
    release({ status: 200, body: { saved: true, version: 'v3' } });
    await settle();
    expect(pane.isOpen()).toBe(false);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it('asks on Close while a save runs, even when an edit reverted the draft, and Save then writes that draft', async () => {
    const { pane, closed } = await opened();
    const releases: Array<(answer: Answer) => void> = [];

    answers['page-settings-save'] = (body) => {
      answers['page-settings-read'] = { status: 200, body: config(body['value'], { settings: { path: 'C:/home/.volant/settings.json', version: `v${releases.length + 2}`, value: body['value'], error: null } }) };
      return new Promise<Answer>((resolve) => releases.push(resolve)) as never;
    };
    type('sessions.model', 'opus');
    buttonIn('.settings-bar', 'Save').click();
    await settle(CHECK_DELAY_MS);
    expect(named('page-settings-save')).toHaveLength(1);

    // Back to the file's value, the draft matches the file, but the save in flight writes opus.
    type('sessions.model', '');
    expect(pane.state()?.dirty).toBe(false);
    host.querySelector<HTMLButtonElement>('.settings-close')!.click();
    expect(pane.isOpen()).toBe(true);
    expect(host.querySelector('.settings-ask .dialog-title')?.textContent).toBe('Save changes to settings?');

    host.querySelector<HTMLButtonElement>('.settings-ask .dialog-button.primary')!.click();
    releases[0]!({ status: 200, body: { saved: true, version: 'v2' } });
    await settle(CHECK_DELAY_MS);
    expect(pane.isOpen()).toBe(true);
    expect(named('page-settings-save').map((one) => one.body['value'])).toEqual([{ sessions: { installHooks: false, model: 'opus' } }, { sessions: { installHooks: false } }]);
    expect(named('page-settings-save')[1]!.body['version']).toBe('v2');
    releases[1]!({ status: 200, body: { saved: true, version: 'v3' } });
    await settle();
    expect(pane.isOpen()).toBe(false);
    expect(closed).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['with a read of the file due', true],
    ['with no read due', false],
  ])('stays open with the refusal and sends no second save when the save already running is refused, %s', async (_, readDue) => {
    const { pane, closed } = await opened();
    let release: (answer: Answer) => void = () => {};
    const refusal = 'settings.json changed on disk after the editor read it. Discard your changes and open Settings again to load it.';

    answers['page-settings-save'] = () => new Promise<Answer>((resolve) => (release = resolve)) as never;
    type('sessions.model', 'opus');
    buttonIn('.settings-bar', 'Save').click();
    await settle(CHECK_DELAY_MS);
    expect(named('page-settings-save')).toHaveLength(1);

    if (readDue) {
      // A config event while the save runs reads the file once the refusal comes.
      answers['page-settings-read'] = { status: 200, body: config({ sessions: { installHooks: true } }, { settings: { path: 'p', version: 'v7', value: { sessions: { installHooks: true } }, error: null } }) };
      await pane.reload();
    }

    host.querySelector<HTMLButtonElement>('.settings-close')!.click();
    host.querySelector<HTMLButtonElement>('.settings-ask .dialog-button.primary')!.click();
    release({ status: 409, body: { errors: [refusal] } });
    await settle(CHECK_DELAY_MS);
    expect(named('page-settings-save')).toHaveLength(1);
    expect(pane.isOpen()).toBe(true);
    expect(closed).not.toHaveBeenCalled();
    expect(texts('.settings-bar .settings-error')).toEqual([refusal]);
    expect(pane.state()?.draft).toEqual({ sessions: { installHooks: false, model: 'opus' } });
    // Save turns off only once the read shows the file changed on disk.
    expect(button('Save').disabled).toBe(readDue);
  });

  it('keeps the draft when the config folder changes, but offers only Discard, since the draft was for the other folder', async () => {
    const { pane } = await opened();

    type('sessions.model', 'opus');
    answers['page-settings-read'] = { status: 200, body: config({}, { configDir: 'D:/other' }) };
    await pane.reload();
    await settle();
    expect(pane.state()?.draft).toEqual({ sessions: { installHooks: false, model: 'opus' } });
    expect(host.querySelector('.settings-warning')?.textContent).toBe('settings.json changed on disk, so your changes cannot be saved. Discard them and open Settings again to load it.');
    expect(button('Save').disabled).toBe(true);
    expect(button('Discard').disabled).toBe(false);
    host.querySelector('.settings')!.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }));
    await settle(CHECK_DELAY_MS);
    expect(named('page-settings-save')).toEqual([]);
  });

  it('saves nothing when the config folder changes while a save waits for its check', async () => {
    const { pane } = await opened();

    answers['page-settings-check'] = (async () => {
      answers['page-settings-read'] = { status: 200, body: config({}, { configDir: 'D:/other' }) };
      answers['page-settings-check'] = { status: 200, body: { issues: [] } };
      await pane.reload();
      return { status: 200, body: { issues: [] } };
    }) as unknown as () => Answer;
    type('sessions.model', 'opus');
    // Saved before the edit's check ran, the save waits for it.
    host.querySelector('.settings')!.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true, bubbles: true }));
    await settle(CHECK_DELAY_MS);
    expect(pane.state()?.config.configDir).toBe('D:/other');
    expect(named('page-settings-save')).toEqual([]);
    expect(host.querySelector('.settings-warning')?.textContent).toBe('settings.json changed on disk, so your changes cannot be saved. Discard them and open Settings again to load it.');
  });

  it('stays open when the config folder changed after Save wrote the draft and before Settings read the file again', async () => {
    const { pane, closed } = await opened();

    answers['page-settings-save'] = () => {
      answers['page-settings-read'] = { status: 200, body: config({}, { configDir: 'D:/other' }) };
      return { status: 200, body: { saved: true, version: 'v2' } };
    };
    type('sessions.model', 'opus');
    host.querySelector<HTMLButtonElement>('.settings-close')!.click();
    host.querySelector<HTMLButtonElement>('.settings-ask .dialog-button.primary')!.click();
    await settle(CHECK_DELAY_MS);
    // The save went to the folder the draft was read from.
    expect(named('page-settings-save').map((one) => one.body['configDir'])).toEqual(['C:/home/.volant']);
    expect(pane.isOpen()).toBe(true);
    expect(closed).not.toHaveBeenCalled();
    expect(pane.state()?.config.configDir).toBe('D:/other');
  });

  it('closes on a press on the dimmed backdrop as Close does, asking first over unsaved changes, and not on a press inside the dialog', async () => {
    const { pane } = await opened();
    const backdrop = host.querySelector<HTMLElement>('.settings-backdrop')!;

    expect(backdrop.querySelector('.settings[role="dialog"]')).not.toBeNull();
    host.querySelector<HTMLElement>('.settings-page')!.click();
    expect(pane.isOpen()).toBe(true);

    type('sessions.model', 'opus');
    host.querySelector<HTMLElement>('.settings-backdrop')!.click();
    await settle();
    expect(host.querySelector('.settings-ask .dialog-title')?.textContent).toBe('Save changes to settings?');
    // The editor behind the question takes no focus until it closes.
    expect(host.querySelector('.settings > .settings-body')?.hasAttribute('inert')).toBe(true);
    expect(host.querySelector('.settings > .settings-bar')?.hasAttribute('inert')).toBe(true);
    button('Keep editing').click();
    await settle();
    expect(pane.isOpen()).toBe(true);
    expect(host.querySelector('.settings > .settings-body')?.hasAttribute('inert')).toBe(false);
    expect(document.activeElement).toBe(host.querySelector('.settings-close'));

    button('Discard').click();
    await settle();
    pane.open();
    await settle();
    host.querySelector<HTMLElement>('.settings-backdrop')!.click();
    expect(pane.isOpen()).toBe(false);
  });

  it('Discard drops every unsaved change and closes', async () => {
    const { pane } = await opened();

    type('sessions.model', 'opus');
    button('Discard').click();
    await settle();
    expect(pane.isOpen()).toBe(false);
    expect(named('page-settings-save')).toHaveLength(0);
  });

  it('shows an error that names no field at the top of every page, opens Advanced for a new error there, and says when settings.json cannot be read', async () => {
    answers['page-settings-check'] = { status: 200, body: { issues: [issue('extra', 'settings.extra is not a setting.'), issue('triage.timeoutSeconds', 'triage.timeoutSeconds must be a whole number of at least 1.'), issue('sessions.nodePath', 'sessions.nodePath must be a path to node or node.exe with no spaces or shell characters.')] } };
    await opened();

    expect(texts('.settings-page-inner > .settings-error')).toEqual(['settings.extra is not a setting. Fix it in settings.json: C:/home/.volant/settings.json']);
    // Each field's error marks its own page: Triage and Advanced, not Sessions, though nodePath sits in the sessions object.
    expect(texts('.settings-nav-entry:has(.settings-errors) .settings-nav-label')).toEqual(['Triage', 'Advanced']);
    await go('triage');
    expect(texts('.settings-page-inner > .settings-error')).toEqual(['settings.extra is not a setting. Fix it in settings.json: C:/home/.volant/settings.json']);
    expect(host.querySelector('.settings-toggle')?.getAttribute('aria-expanded')).toBe('true');
    expect(host.querySelector('[data-path="triage.timeoutSeconds"] .settings-field-error')?.textContent).toBe('triage.timeoutSeconds must be a whole number of at least 1.');
    // The operator can close it again.
    host.querySelector<HTMLButtonElement>('.settings-toggle')!.click();
    await settle();
    expect(host.querySelector('[data-path="triage.timeoutSeconds"]')).toBeNull();
    await go('advanced');
    expect(host.querySelector('[data-path="sessions.nodePath"] .settings-field-error')?.textContent).toBe('sessions.nodePath must be a path to node or node.exe with no spaces or shell characters.');

    answers['page-settings-read'] = { status: 200, body: config(undefined, { settings: { path: 'C:/s.json', version: null, value: undefined, error: 'Unexpected token } in JSON at position 4' } }) };
    answers['page-settings-check'] = { status: 200, body: { issues: [] } };
    host = document.createElement('div');
    document.body.replaceChildren(host);

    const other = start();

    other.pane.open();
    await settle();
    // settings.json's path shows with its error, since no page shows it then.
    expect(texts('.settings-page .settings-error')).toEqual(['C:/s.json: Unexpected token } in JSON at position 4']);
    expect(host.querySelector('.settings-page .settings-message')?.textContent).toBe('Fix the file in an editor; the page reads it again when it changes.');
    expect(host.querySelector('.settings-status')?.textContent).toBe('settings.json cannot be read');
    // The navigation stays, as the server's answer names the file and the config folder.
    expect(texts('.settings-nav-entry .settings-nav-label')).toEqual(['Repositories', 'Sessions', 'Triage', 'Sources', 'Playbooks', 'Schedules', 'Alerts and display', 'Appearance', 'Devices', 'Advanced']);
  });

  it('opens at the page it is given and lists the paired devices there while settings.json cannot be read', async () => {
    answers['page-settings-read'] = { status: 200, body: config(undefined, { settings: { path: 'C:/s.json', version: null, value: undefined, error: 'Unexpected token } in JSON at position 4' } }) };
    answers['page-devices'] = { status: 200, body: { devices: [{ id: '0123abcd', label: 'Android · Chrome', host: 'pc.tail.ts.net', login: 'alex@example.com', createdAt: Date.now(), usedAt: Date.now(), current: false }] } };
    const { pane } = start();

    pane.open('devices');
    await settle();
    expect(host.querySelector('.settings-page-title h2')?.textContent).toBe('Devices');
    expect(named('page-devices')).toHaveLength(1);
    expect(texts('.settings-devices .device-name')).toEqual(['Android · Chrome']);
    expect([...host.querySelectorAll('[data-key="device-0123abcd"] button')].map((one) => one.textContent)).toEqual(['Sign out']);
  });

  it('says why when the server does not answer', async () => {
    answers['page-settings-read'] = { status: 0, body: { error: 'The server did not answer: offline' } };
    await opened();

    expect(host.querySelector('.settings-message')?.textContent).toBe('The server did not answer: offline');
  });

  it("leaves a playbook's errors off General, shows a null value as empty, and shows a failed read in the navigation for a phone", async () => {
    answers['page-settings-read'] = { status: 200, body: config({ sessions: { installHooks: false, model: null }, playbooks: { 'dev:x': { description: 'X', template: '{{nope}}' } } }) };
    answers['page-settings-check'] = { status: 200, body: { issues: [{ path: 'playbooks.dev:x.template', message: 'playbooks.dev:x: Unknown template variable: nope.', scope: 'playbook' }] } };
    await opened();

    expect(host.querySelectorAll('.settings-page .settings-error')).toHaveLength(0);
    expect(host.querySelector('.settings-nav-entry.current .settings-errors')).toBeNull();
    expect(host.querySelector('.settings-status')?.textContent).toBe('1 error');
    expect(field<HTMLInputElement>('sessions.model').value).toBe('');

    host = document.createElement('div');
    document.body.replaceChildren(host);
    answers['page-settings-read'] = { status: 0, body: { error: 'The server did not answer: offline' } };
    await opened();
    expect(host.querySelector('.settings-nav .settings-nav-message')?.textContent).toBe('The server did not answer: offline');
  });

  it('on a phone shows the navigation first, drills into a group and a page, and goes back up one level at a time with Back', async () => {
    // A phone on its side: the phone's layout by its screen, though the window is wide.
    vi.stubGlobal('screen', { width: 390, height: 844 });
    window.innerWidth = 844;
    onTestFinished(() => {
      vi.unstubAllGlobals();
    });
    answers['page-settings-read'] = { status: 200, body: config({ sessions: { installHooks: false }, playbooks: { 'dev:x': { description: 'X', template: 'Do' } } }) };
    await opened();

    const settingsBox = host.querySelector('.settings')!;
    const back = () => host.querySelector<HTMLButtonElement>('.settings-back')!.click();
    const go = async (key: string) => {
      host.querySelector<HTMLButtonElement>(`.settings-nav-entry[data-key="${key}"]`)!.click();
      await settle();
    };

    expect(settingsBox.getAttribute('data-drill')).toBe('nav');
    expect(settingsBox.getAttribute('data-depth')).toBe('0');
    await go('sessions');
    expect(settingsBox.getAttribute('data-drill')).toBe('page');
    expect(document.activeElement).toBe(host.querySelector('.settings-page-title h2'));
    back();
    await settle();
    expect(settingsBox.getAttribute('data-drill')).toBe('nav');
    expect(document.activeElement?.textContent).toContain('Sessions');

    // Playbooks drills into its own list, a namespace into its, which starts with the namespace's table.
    await go('playbooks');
    expect(settingsBox.getAttribute('data-depth')).toBe('1');
    expect(texts('.settings-nav-heading')).toEqual(['Playbooks']);
    expect(texts('.settings-nav-entry .settings-nav-label')).toEqual(['dev', '+ New playbook']);
    await go('namespace:dev');
    expect(texts('.settings-nav-heading')).toEqual(['dev']);
    expect(texts('.settings-nav-entry .settings-nav-label')).toEqual(['All dev playbooks', 'x']);
    await go('playbook:dev:x');
    expect(settingsBox.getAttribute('data-drill')).toBe('page');
    expect(host.querySelector('.settings-page-title h2')?.textContent).toBe('dev:x');

    // Back goes up one level at a time: the namespace's list, Playbooks' list, then the categories with the focus on Playbooks.
    back();
    await settle();
    expect(texts('.settings-nav-heading')).toEqual(['dev']);
    expect(host.querySelector('.settings-nav-entry.current')?.getAttribute('data-key')).toBe('playbook:dev:x');
    back();
    await settle();
    expect(texts('.settings-nav-heading')).toEqual(['Playbooks']);
    expect(document.activeElement?.getAttribute('data-key')).toBe('namespace:dev');
    back();
    await settle();
    expect(settingsBox.getAttribute('data-depth')).toBe('0');
    expect(texts('.settings-nav-heading')).toEqual(['Work', 'App']);
    expect(document.activeElement?.getAttribute('data-key')).toBe('playbooks');

    // An Add entry's new page takes the focus from the hidden navigation.
    await go('sources');
    await go('add-source:github');
    expect(document.activeElement).toBe(host.querySelector('.settings-page-title h2'));
    expect(document.activeElement?.textContent).toBe('GitHub');

    // Removing it opens Sessions, from which Back goes to the categories, not the Sources list it was reached from.
    button('Remove source').click();
    await settle();
    expect(host.querySelector('.settings-page-title h2')?.textContent).toBe('Sessions');
    back();
    await settle();
    expect(settingsBox.getAttribute('data-depth')).toBe('0');
    expect(texts('.settings-nav-heading')).toEqual(['Work', 'App']);
  });

  it("shows a field's help under its label, read with its control, and no help where it has none", async () => {
    await opened();

    const help = host.querySelector('[data-path="sessions.concurrency"] .settings-help')!;

    expect(help.textContent).toBe('1 to 10. A start waits as queued while this many sessions run.');
    expect(help.closest('.settings-caption')?.querySelector('label')?.textContent).toBe('Session concurrency');
    expect(field<HTMLInputElement>('sessions.concurrency').getAttribute('aria-describedby')).toBe(help.id);
    await go('triage');
    host.querySelector<HTMLButtonElement>('.settings-toggle')!.click();
    await settle();
    expect(host.querySelector('[data-path="triage.concurrency"] .settings-help')).toBeNull();
    expect(field<HTMLInputElement>('triage.concurrency').hasAttribute('aria-describedby')).toBe(false);
    // An on/off setting is a switch on its row's right, and the whole row is its label, so a press anywhere on the row flips it.
    await go('advanced');
    const codeMode = field<HTMLInputElement>('sessions.codeMode');
    const row = codeMode.closest('label.settings-switch-row')!;

    expect(codeMode.getAttribute('role')).toBe('switch');
    // Its name is the label alone, the help its description, though both lie inside the row's label.
    expect(document.getElementById(codeMode.getAttribute('aria-labelledby')!)?.textContent).toBe('Code Mode');
    expect(document.getElementById(codeMode.getAttribute('aria-describedby')!)?.textContent).toBe(row.querySelector('.settings-help')!.textContent);
    expect(codeMode.closest('.settings-switch')?.previousElementSibling?.classList.contains('settings-caption')).toBe(true);
    expect(row.closest('[data-path="sessions.codeMode"]')).not.toBeNull();
    const was = codeMode.checked;

    row.querySelector<HTMLElement>('.settings-help')!.click();
    expect(codeMode.checked).toBe(!was);
  });

  it('shows Browser extension and App shortcut on Alerts and display only when Embedded browser tabs is enabled, adapting copy for remote devices', async () => {
    await opened(true);
    await go('display');
    expect(host.querySelector('[data-key="settings-extension"]')).toBeNull();
    expect(host.querySelector('[data-key="settings-shortcut"]')).toBeNull();

    // Toggling Embedded browser tabs on reveals both blocks with local copy.
    field<HTMLInputElement>('web.iframeBrowser').click();
    await settle();
    expect(host.querySelector('[data-key="settings-extension"]')?.textContent).toContain('reaches Volant Code on this computer');
    expect(host.querySelector<HTMLAnchorElement>('[data-key="settings-extension"] a.dialog-button.primary')?.getAttribute('href')).toBe('/page/volant-extension.zip');
    expect(host.querySelector('[data-key="settings-shortcut"]')).not.toBeNull();

    // Toggling off hides both blocks again.
    field<HTMLInputElement>('web.iframeBrowser').click();
    await settle();
    expect(host.querySelector('[data-key="settings-extension"]')).toBeNull();
    expect(host.querySelector('[data-key="settings-shortcut"]')).toBeNull();

    // On a linked/paired device (`local: false`), extension copy explains that it reaches Volant Code through this page.
    answers['page-settings-read'] = { status: 200, body: config({ web: { iframeBrowser: true } }) };
    const remote = await opened(false);

    await go('display');
    expect(host.querySelector('[data-key="settings-extension"]')?.textContent).toContain('reaches Volant Code through this page');
    expect(host.querySelector('[data-key="settings-shortcut"]')).not.toBeNull();
    remote.end();
  });

  it('hides Devices and Advanced on linked devices and redirects attempts to open them', async () => {
    const remote = start(false);

    remote.pane.open('devices');
    await settle();
    expect(texts('.settings-nav-entry .settings-nav-label')).toEqual(['Repositories', 'Sessions', 'Triage', 'Sources', 'Playbooks', 'Schedules', 'Alerts and display', 'Appearance']);
    expect(host.querySelector('.settings-page-title h2')?.textContent).toBe('Sessions');
    expect(posts.some((one) => one.name === 'page-devices')).toBe(false);

    remote.pane.open('advanced');
    await settle();
    expect(host.querySelector('.settings-page-title h2')?.textContent).toBe('Sessions');
    remote.end();
  });
  it("shows a block for each colour scheme, whose Choose image… and Remove act at once on its own image, and whose Dim and Blur Save writes under its scheme, each warning below the defaults", async () => {
    const images: Record<string, string | null> = { light: null, dark: null };
    const set = vi.fn(async (scheme: 'light' | 'dark', file: File) => (file.name === 'big.png' ? 'big.png is larger than 10 MB.' : ((images[scheme] = `${scheme}-v7`), null)));
    const remove = vi.fn(async (scheme: 'light' | 'dark') => ((images[scheme] = null), null));
    const ended = new AbortController();

    onTestFinished(() => ended.abort());

    const pane = settings(host, { signal: ended.signal, post: async (name: string, body: Record<string, unknown>) => (posts.push({ name, body }), (answers[name] as Answer) ?? { status: 404, body: { error: 'not found' } }), closed: () => {}, local: () => true, background: { image: (scheme) => images[scheme]!, set, remove } });

    pane.open();
    await settle();
    await go('appearance');

    const light = '[data-key="settings-background-light"]';
    const dark = '[data-key="settings-background-dark"]';
    const choose = (block: string, name: string) => {
      const input = host.querySelector<HTMLInputElement>(`${block} input[type=file]`)!;

      Object.defineProperty(input, 'files', { configurable: true, value: [new File(['png'], name, { type: 'image/png' })] });
      input.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const slider = (path: string) => field<HTMLInputElement>(path);

    for (const block of [light, dark]) {
      expect(host.querySelector(`${block} .background-thumb`)?.textContent).toBe('No image');
      expect(buttonIn(block, 'Remove').disabled).toBe(true);
      expect(host.querySelector<HTMLInputElement>(`${block} input[type=file]`)!.accept).toBe('image/png,image/jpeg,image/webp');
      expect(texts(`${block} .settings-range-value`)).toEqual(['60%', '24 px']);
      expect(host.querySelector(`${block} .background-low`)).toBeNull();
    }

    expect([slider('web.background.light.dim').value, slider('web.background.light.dim').min, slider('web.background.light.dim').max]).toEqual(['60', '0', '90']);
    expect([slider('web.background.dark.blur').value, slider('web.background.dark.blur').min, slider('web.background.dark.blur').max]).toEqual(['24', '0', '48']);

    // A refused file says why under its own block and keeps no image; a taken one shows at its scheme's and version's address, in its block only.
    choose(dark, 'big.png');
    await settle();
    expect([texts(`${dark} .settings-field-error`), texts(`${light} .settings-field-error`)]).toEqual([['big.png is larger than 10 MB.'], []]);
    choose(dark, 'dusk.png');
    await settle();
    choose(light, 'dawn.png');
    await settle();
    expect(set.mock.calls.map(([scheme, file]) => `${scheme} ${file.name}`)).toEqual(['dark big.png', 'dark dusk.png', 'light dawn.png']);
    expect(host.querySelector(`${dark} .background-thumb img`)?.getAttribute('src')).toBe('/v1/conversation/background?scheme=dark&v=dark-v7');
    expect(host.querySelector(`${light} .background-thumb img`)?.getAttribute('src')).toBe('/v1/conversation/background?scheme=light&v=light-v7');
    expect(host.querySelector(`${dark} .settings-field-error`)).toBeNull();
    buttonIn(light, 'Remove').click();
    await settle();
    expect(remove.mock.calls).toEqual([['light']]);
    expect(host.querySelector(`${light} .background-thumb`)?.textContent).toBe('No image');
    expect(host.querySelector(`${dark} .background-thumb img`)).not.toBeNull();
    // Neither touches settings.json, so the bar stays away.
    expect(host.querySelector('.settings-bar')).toBeNull();

    // The dark thumbnail previews the draft's Dim and Blur; light's sliders leave it.
    const preview = () => (host.querySelector<HTMLElement>(`${dark} .background-thumb`)!.style.getPropertyValue('--vc-thumb-dim'));

    expect(preview()).toBe('60%');
    slider('web.background.dark.dim').value = '30';
    slider('web.background.dark.dim').dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    slider('web.background.light.blur').value = '40';
    slider('web.background.light.blur').dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    expect([texts(`${light} .settings-range-value`), texts(`${dark} .settings-range-value`), preview()]).toEqual([['60%', '40 px'], ['30%', '24 px'], '30%']);
    expect([host.querySelector(`${light} .background-low`), host.querySelector(`${dark} .background-low`)?.textContent]).toEqual([null, 'Below the defaults (60% and 24 px), text can be hard to read over a bright image.']);
    answers['page-settings-save'] = { status: 200, body: { saved: true, version: 'v2' } };
    button('Save').click();
    await settle();
    expect(named('page-settings-save').map((one) => one.body['value'])).toEqual([{ sessions: { installHooks: false }, web: { background: { dark: { dim: 30 }, light: { blur: 40 } } } }]);
  });

  it('marks Appearance unsaved while either scheme\'s Dim or Blur changes, and shows their errors under their sliders, marking Appearance', async () => {
    answers['page-settings-check'] = { status: 200, body: { issues: [issue('web.background.dark.blur', 'web.background.dark.blur must be a whole number from 0 to 48.')] } };
    await opened();

    expect(texts('.settings-nav-entry:has(.settings-errors) .settings-nav-label')).toEqual(['Appearance']);
    await go('appearance');
    expect(texts('[data-path="web.background.dark.blur"] .settings-field-error')).toEqual(['web.background.dark.blur must be a whole number from 0 to 48.']);
    expect(host.querySelector('[data-path="web.background.light.blur"] .settings-field-error')).toBeNull();
    // Each block draws its Dim and Blur as sliders only, not also as number fields.
    expect(host.querySelectorAll('[data-path="web.background.light.dim"]')).toHaveLength(1);
    expect(host.querySelector('.settings-nav-entry.current .settings-dirty')).toBeNull();

    field<HTMLInputElement>('web.background.light.dim').value = '40';
    field<HTMLInputElement>('web.background.light.dim').dispatchEvent(new Event('input', { bubbles: true }));
    await settle();
    expect(texts('.settings-nav-entry:has(.settings-dirty) .settings-nav-label')).toEqual(['Appearance']);
  });
});
