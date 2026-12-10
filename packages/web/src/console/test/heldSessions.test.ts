import { rendered } from '../../test/rendered.js';
import { describe, expect, it, vi } from 'vitest';
import { act } from 'preact/test-utils';
import { parseIdleSeconds, parseMemoryBytes, sortHeldRows } from '../heldSessions.js';
import type { HeldRow } from '../heldSessions.js';
import { posts, answers, root, start, flush, click, review, hello, header, orphans, listGroup, listRow } from '../../list/test/listHeaderFixtures.js';
import { scope } from '../../test/pageFixtures.js';

describe('Task Manager sorting helpers', () => {
  it('parses memory sizes in B, KB, MB, GB, TB and returns -1 for missing values', () => {
    expect(parseMemoryBytes('-')).toBe(-1);
    expect(parseMemoryBytes('')).toBe(-1);
    expect(parseMemoryBytes('512 B')).toBe(512);
    expect(parseMemoryBytes('10 KB')).toBe(10 * 1024);
    expect(parseMemoryBytes('128 MB')).toBe(128 * 1024 * 1024);
    expect(parseMemoryBytes('1.5 GB')).toBe(1.5 * 1024 ** 3);
    expect(parseMemoryBytes('2 TB')).toBe(2 * 1024 ** 4);
  });

  it('parses idle durations with s, m, h, d units and returns -1 for missing values', () => {
    expect(parseIdleSeconds('-')).toBe(-1);
    expect(parseIdleSeconds('')).toBe(-1);
    expect(parseIdleSeconds('0m')).toBe(0);
    expect(parseIdleSeconds('45s')).toBe(45);
    expect(parseIdleSeconds('2h 5m')).toBe(2 * 3600 + 5 * 60);
    expect(parseIdleSeconds('1d 3h 10m')).toBe(86400 + 3 * 3600 + 10 * 60);
  });

  it('sorts rows numerically for memory, idle, and clients, and case-insensitively for text columns', () => {
    const base: HeldRow = { session: 's1', item: 'gh 1', workItemId: 1, nativeSessionId: 'n1', cwd: 'D:/a', state: 'idle', idle: '0m', memory: '10 MB', clients: 0, orphan: false, exited: false };
    const rows: HeldRow[] = [
      { ...base, session: 'a', memory: '1.5 GB', idle: '2h 5m', clients: 2 },
      { ...base, session: 'b', memory: '512 KB', idle: '30m', clients: 0 },
      { ...base, session: 'c', memory: '128 MB', idle: '1d 1h', clients: 1 },
      { ...base, session: 'd', memory: '-', idle: '-', clients: 3 },
    ];

    expect(sortHeldRows(rows, 'memory', 'asc').map((row) => row.session)).toEqual(['d', 'b', 'c', 'a']);
    expect(sortHeldRows(rows, 'memory', 'desc').map((row) => row.session)).toEqual(['a', 'c', 'b', 'd']);
    expect(sortHeldRows(rows, 'idle', 'asc').map((row) => row.session)).toEqual(['d', 'b', 'a', 'c']);
    expect(sortHeldRows(rows, 'idle', 'desc').map((row) => row.session)).toEqual(['c', 'a', 'b', 'd']);
    expect(sortHeldRows(rows, 'clients', 'asc').map((row) => row.session)).toEqual(['b', 'c', 'a', 'd']);
    expect(sortHeldRows(rows, 'clients', 'desc').map((row) => row.session)).toEqual(['d', 'a', 'c', 'b']);
  });
});

describe('heldSessions (Task Manager)', () => {
  it('lists held sessions in the Task Manager table from the icon strip and Review, confirms Stop, refreshes, and shows server refusals verbatim', async () => {
    const { page, source } = start(false);
    const orphan = { session: 'orphan', item: 'No work item', workItemId: null, nativeSessionId: '-', cwd: 'D:/scratch/<folder>', state: 'live', idle: '2h 5m', memory: '128 MB', clients: 0, orphan: true, exited: false };
    const owned = { ...orphan, session: 'owned', item: 'gh 8 · Fix login', workItemId: 8, nativeSessionId: 'native-8', state: 'idle', clients: 2, orphan: false };
    let list!: () => void;

    answers['/held-list'] = { status: 200, body: { held: [orphan, owned, { ...owned, session: 'exited', state: 'exited', exited: true }] }, wait: new Promise<void>((resolve) => (list = resolve)) };
    await hello(source, { header: header({ notices: [orphans] }) });
    await click('[data-action="icon-strip-task-manager"]');
    expect(root.querySelector('.task-manager-title')?.textContent).toBe('Task Manager');
    expect(root.querySelector('.task-manager-header .task-manager-back .codicon-arrow-left')).not.toBeNull();
    expect(root.querySelector('.task-manager-header .list-toggle')).toBeNull();
    expect(root.querySelector('.task-manager-header .codicon-pulse')).toBeNull();
    expect(root.querySelector('.task-manager-header .codicon-close')).toBeNull();
    expect(root.querySelector('.task-manager-header [data-action="list-held-refresh"]')).toBeNull();
    expect(root.querySelector('#tm-panel-sessions .task-manager-toolbar [data-action="list-held-refresh"]')).not.toBeNull();
    expect(root.querySelector('.task-manager')?.textContent).toContain('Loading…');
    list();
    await flush();
    expect(root.querySelectorAll('tr.held-row')).toHaveLength(3);
    expect([...root.querySelectorAll('table.tm-table thead th')].map((cell) => cell.textContent?.trim())).toEqual([
      'Work item',
      'State',
      'Memory',
      'Idle',
      'Terminals',
      'Folder',
      'Volant Code ID',
      'Agent ID',
      'Action',
    ]);
    expect([...root.querySelectorAll('tr.held-row')[0]!.querySelectorAll('td')].slice(0, 8).map((cell) => cell.textContent)).toEqual([
      'No work item',
      'live',
      '128 MB',
      '2h 5m',
      '0',
      'D:/scratch/<folder>',
      'orphan',
      '-',
    ]);
    expect(root.querySelector('tr.held-row td[title="D:/scratch/<folder>"]')?.children).toHaveLength(0);
    expect(root.querySelector('tr.held-row[data-session="owned"] [data-action="task-manager-open-item"]')?.textContent).toBe('gh 8 · Fix login');
    expect([...root.querySelectorAll('tr.held-row [data-action="list-held-stop"]')].map((button) => button.textContent)).toEqual(['Stop', 'Stop', 'Stop']);
    expect(root.querySelector<HTMLButtonElement>('[data-action="list-held-stop"][data-id="exited"]')!.disabled).toBe(true);
    // An exited session has nothing to stop: its disabled Stop asks nothing.
    await click('[data-action="list-held-stop"][data-id="exited"]');
    expect(root.querySelector('.held-confirm')).toBeNull();
    await click('[data-action="list-held-stop"][data-id="orphan"]');
    expect(root.querySelector('.held-confirm .dialog-title')?.textContent).toBe('Stop open session orphan?');
    expect(root.querySelector('.held-confirm .dialog-detail')?.textContent).toBe('Session orphan in D:/scratch/<folder>. Its process ends and anything it is doing stops.');
    expect(document.activeElement?.textContent).toBe('Cancel');
    // Escape cancels the inline Stop confirmation.
    act(() => void root.querySelector('.task-manager')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    await rendered();
    expect(root.querySelector('.held-confirm')).toBeNull();
    expect(posts.some((post) => post.url.endsWith('/held-stop'))).toBe(false);
    await click('[data-action="list-held-stop"][data-id="owned"]');
    expect(root.querySelector('.held-confirm .dialog-title')?.textContent).toBe('Stop the open session of gh 8 · Fix login?');
    answers['/held-stop'] = { status: 404, body: { error: 'No open session owned.' } };
    await click('[data-action="list-held-confirm"]');
    await vi.waitFor(() => expect(root.querySelector('.dialog-error')?.textContent).toBe('No open session owned.'));
    await click('[data-action="list-held-stop"][data-id="orphan"]');
    answers['/held-stop'] = { status: 200, body: { stopped: 'orphan' } };
    answers['/held-list'] = { status: 200, body: { held: [] } };
    await click('[data-action="list-held-confirm"]');
    await vi.waitFor(() => expect(root.querySelector('.task-manager')?.textContent).toContain('No open sessions. They appear here while they run.'));
    expect(posts.filter((post) => post.url.endsWith('/held-stop')).map((post) => post.body['id'])).toEqual(['owned', 'orphan']);
    expect(root.querySelector('.task-manager')?.textContent).toContain('Stopped open session orphan.');
    await click('[data-action="task-manager-back"]');
    expect(root.querySelector('.task-manager')).toBeNull();
    await review();
    await flush();
    expect(root.querySelector('.task-manager')).not.toBeNull();
    page.close();
  });

  it('toggles from the icon strip with active state, hides #detail while open, and sorts table columns', async () => {
    window.innerWidth = 1600;
    const { page, source } = start();
    const rows = [
      { session: 's-big', item: 'gh 2 · Big', workItemId: 2, nativeSessionId: 'n2', cwd: 'D:/b', state: 'running', idle: '2h 5m', memory: '1.5 GB', clients: 2, orphan: false, exited: false },
      { session: 's-small', item: 'gh 1 · Small', workItemId: 1, nativeSessionId: 'n1', cwd: 'D:/a', state: 'idle', idle: '10m', memory: '64 MB', clients: 0, orphan: false, exited: false },
      { session: 's-none', item: 'No work item', workItemId: null, nativeSessionId: '-', cwd: 'D:/c', state: 'exited', idle: '-', memory: '-', clients: 1, orphan: true, exited: true },
    ];

    answers['/held-list'] = { status: 200, body: { held: rows } };
    await hello(source, {
      groups: [listGroup('progress', [listRow(1, { title: 'Small' }), listRow(2, { title: 'Big' })])],
      scope,
    });
    expect(root.classList.contains('wide')).toBe(true);

    const toggleButton = () => root.querySelector<HTMLButtonElement>('[data-action="icon-strip-task-manager"]')!;

    expect(toggleButton().getAttribute('aria-pressed')).toBe('false');
    expect(toggleButton().classList.contains('active')).toBe(false);

    await click('[data-action="icon-strip-task-manager"]');
    await flush();
    expect(toggleButton().getAttribute('aria-pressed')).toBe('true');
    expect(toggleButton().classList.contains('active')).toBe(true);
    expect(root.querySelector('.task-manager')).not.toBeNull();
    // Detail column and composer hide while Task Manager is open.
    expect(root.classList.contains('wide')).toBe(false);
    expect(root.classList.contains('off-conversation')).toBe(true);

    // Sort by Memory ascending then descending.
    const rowOrder = () => [...root.querySelectorAll<HTMLElement>('tr.held-row')].map((row) => row.dataset['session']);

    await click('button.tm-sort[data-sort="memory"]');
    expect(root.querySelector('button.tm-sort[data-sort="memory"]')?.closest('th')?.getAttribute('aria-sort')).toBe('ascending');
    expect(rowOrder()).toEqual(['s-none', 's-small', 's-big']);

    await click('button.tm-sort[data-sort="memory"]');
    expect(root.querySelector('button.tm-sort[data-sort="memory"]')?.closest('th')?.getAttribute('aria-sort')).toBe('descending');
    expect(rowOrder()).toEqual(['s-big', 's-small', 's-none']);

    // Sort by Idle ascending.
    await click('button.tm-sort[data-sort="idle"]');
    expect(root.querySelector('button.tm-sort[data-sort="idle"]')?.closest('th')?.getAttribute('aria-sort')).toBe('ascending');
    expect(root.querySelector('button.tm-sort[data-sort="memory"]')?.closest('th')?.getAttribute('aria-sort')).toBeNull();
    expect(rowOrder()).toEqual(['s-none', 's-small', 's-big']);

    // Clicking the icon strip button again closes Task Manager and restores the detail column.
    await click('[data-action="icon-strip-task-manager"]');
    expect(root.querySelector('.task-manager')).toBeNull();
    expect(toggleButton().getAttribute('aria-pressed')).toBe('false');
    expect(toggleButton().classList.contains('active')).toBe(false);
    expect(root.classList.contains('wide')).toBe(true);
    page.close();
  });

  it('opens a work item and closes Task Manager when clicking a work item link in the table or a row in the sidebar', async () => {
    const { page, source } = start();
    const rows = [
      { session: 's2', item: 'gh 2 · Second', workItemId: 2, nativeSessionId: 'n2', cwd: 'D:/w', state: 'running', idle: '1m', memory: '100 MB', clients: 1, orphan: false, exited: false },
    ];

    answers['/held-list'] = { status: 200, body: { held: rows } };
    await hello(source, { groups: [listGroup('progress', [listRow(1, { title: 'First' }), listRow(2, { title: 'Second' })])] });

    // Open Task Manager, then click work item 2 inside the table.
    await click('[data-action="icon-strip-task-manager"]');
    await flush();
    expect(root.querySelector('.task-manager')).not.toBeNull();
    await click('[data-action="task-manager-open-item"][data-work-item="2"]');
    await flush();
    expect(root.querySelector('.task-manager')).toBeNull();
    expect(posts.some((post) => post.url.endsWith('/select') && post.body['workItemId'] === 2)).toBe(true);

    // Reopen Task Manager, then select work item 1 from the sidebar list.
    await click('[data-action="icon-strip-task-manager"]');
    await flush();
    expect(root.querySelector('.task-manager')).not.toBeNull();
    await click('.side [data-work-item="1"]');
    await flush();
    expect(root.querySelector('.task-manager')).toBeNull();
    expect(posts.some((post) => post.url.endsWith('/select') && post.body['workItemId'] === 1)).toBe(true);
    page.close();
  });

  it('refreshes held state while open, preserves focus, and ignores answers after closing', async () => {
    vi.useFakeTimers();
    const { page, source } = start();
    const row = { session: 's', item: 'gh 8', workItemId: 8, nativeSessionId: 'native', cwd: 'D:/w', state: 'running', idle: '0m', memory: '-', clients: 1, orphan: false, exited: false };

    answers['/held-list'] = { status: 200, body: { held: [row] } };
    await hello(source);
    await click('[data-action="icon-strip-task-manager"]');
    await vi.advanceTimersByTimeAsync(0);
    await rendered();
    const button = root.querySelector<HTMLElement>('[data-action="list-held-stop"]')!;

    button.focus();
    await rendered();
    answers['/held-list'] = { status: 200, body: { held: [{ ...row, state: 'idle', clients: 0 }] } };
    await vi.advanceTimersByTimeAsync(5000);
    await rendered();
    expect(root.querySelector('tr.held-row')?.textContent).toContain('idle');
    expect(document.activeElement).toBe(button);
    let refreshDone: () => void = () => {};

    answers['/held-list'] = { status: 200, body: { held: [row] }, wait: new Promise<void>((resolve) => (refreshDone = resolve)) };
    await vi.advanceTimersByTimeAsync(5000);
    await rendered();
    expect((button as HTMLButtonElement).disabled).toBe(false);
    expect(document.activeElement).toBe(button);
    refreshDone();
    await vi.advanceTimersByTimeAsync(0);
    await rendered();
    await click('[data-action="list-held-stop"]');
    await vi.advanceTimersByTimeAsync(10000);
    await rendered();
    expect(root.querySelector('.held-confirm')).not.toBeNull();
    await click('[data-action="list-held-cancel"]');
    await vi.advanceTimersByTimeAsync(0);
    await rendered();
    let release: () => void = () => {};

    answers['/held-list'] = { status: 200, body: { held: [] }, wait: new Promise<void>((resolve) => (release = resolve)) };
    await click('[data-action="list-held-refresh"]');
    await click('[data-action="task-manager-back"]');
    release();
    await vi.advanceTimersByTimeAsync(10000);
    await rendered();
    expect(root.querySelector('.task-manager')).toBeNull();
    page.close();
  });

  it('drops a list started before Stop and refreshes after that action', async () => {
    vi.useFakeTimers();
    const { page, source } = start();
    const row = { session: 's', item: 'No work item', workItemId: null, nativeSessionId: '-', cwd: 'D:/w', state: 'live', idle: '0m', memory: '-', clients: 0, orphan: true, exited: false };

    answers['/held-list'] = { status: 200, body: { held: [row] } };
    await hello(source, { header: header({ notices: [orphans] }) });
    await review();
    await vi.advanceTimersByTimeAsync(0);
    await rendered();
    let release: () => void = () => {};

    answers['/held-list'] = { status: 200, body: { held: [row] }, wait: new Promise<void>((resolve) => (release = resolve)) };
    await vi.advanceTimersByTimeAsync(5000);
    await rendered();
    await click('[data-action="list-held-stop"]');
    answers['/held-stop'] = { status: 200, body: { stopped: 's' } };
    await click('[data-action="list-held-confirm"]');
    await vi.advanceTimersByTimeAsync(0);
    await rendered();
    expect(root.querySelector('.task-manager')?.textContent).toContain('Stopped open session s.');
    expect(root.querySelector<HTMLButtonElement>('[data-action="list-held-stop"]')!.disabled).toBe(false);
    answers['/held-list'] = { status: 200, body: { held: [] } };
    release();
    await vi.advanceTimersByTimeAsync(0);
    await rendered();
    expect(root.querySelector('tr.held-row')).toBeNull();
    expect(root.querySelector('.task-manager')?.textContent).toContain('No open sessions.');
    page.close();
  });

  it('recovers from a list refusal and ignores a closed sheet while a new one loads', async () => {
    const { page, source } = start();

    await hello(source, { header: header({ notices: [orphans] }) });
    answers['/held-list'] = { status: 500, body: { error: 'The holder did not answer.' } };
    await review();
    await flush();
    expect(root.querySelector('.dialog-error')?.textContent).toBe('The holder did not answer.');
    answers['/held-list'] = { status: 200, body: { held: [] } };
    await click('[data-action="list-held-refresh"]');
    await flush();
    expect(root.querySelector('.dialog-error')).toBeNull();
    let release: () => void = () => {};

    answers['/held-list'] = { status: 200, body: { held: [] }, wait: new Promise<void>((resolve) => (release = resolve)) };
    await click('[data-action="list-held-refresh"]');
    await click('[data-action="task-manager-back"]');
    answers['/held-list'] = { status: 403, body: { error: 'Remote access no longer allows this device.' } };
    await review();
    await flush();
    expect(root.querySelector('.dialog-error')?.textContent).toBe('Remote access no longer allows this device.');
    release();
    await flush();
    expect(root.querySelector('.dialog-error')?.textContent).toBe('Remote access no longer allows this device.');
    page.close();
  });

  it('reads the list no more once the page closed, whatever answer was on its way', async () => {
    vi.useFakeTimers();
    const { page, source } = start();
    let release: () => void = () => {};

    answers['/held-list'] = { status: 200, body: { held: [] }, wait: new Promise<void>((resolve) => (release = resolve)) };
    await hello(source);
    await click('[data-action="icon-strip-task-manager"]');
    page.close();
    release();
    await vi.advanceTimersByTimeAsync(20000);
    await rendered();
    expect(posts.filter((post) => post.url.endsWith('/held-list'))).toHaveLength(1);
    expect(root.querySelector('.task-manager')).toBeNull();
  });

  it('focuses Refresh when Task Manager opens and restores focus to the icon strip button on close', async () => {
    window.innerWidth = 1440;
    const { page, source } = start();

    answers['/held-list'] = { status: 200, body: { held: [] } };
    await hello(source);
    await click('[data-action="icon-strip-task-manager"]');
    expect(root.querySelector('.task-manager-title')?.textContent).toBe('Task Manager');
    expect(document.activeElement).toBe(root.querySelector('[data-action="list-held-refresh"]'));
    await flush();
    await click('[data-action="task-manager-back"]');
    expect(root.querySelector('.task-manager')).toBeNull();
    expect(document.activeElement).toBe(root.querySelector('[data-action="icon-strip-task-manager"]'));
    page.close();
  });

  it('closes the open drawer and toggles Task Manager when clicking the icon strip button in unpinned mode', async () => {
    localStorage.setItem('volant.listUnpinned', '1');
    window.innerWidth = 1024;
    history.replaceState(null, '', '#w=1');
    const { page, source } = start();

    answers['/held-list'] = { status: 200, body: { held: [] } };
    await hello(source, { groups: [listGroup('progress', [listRow(1)])], scope });
    // Open the unpinned drawer first.
    await click('.icon-strip [data-group="progress"]');
    expect(root.classList.contains('drawer-open')).toBe(true);

    // Clicking the Task Manager button in the always-visible strip closes the drawer and opens Task Manager.
    const button = root.querySelector<HTMLElement>('[data-action="icon-strip-task-manager"]')!;

    act(() => void button.dispatchEvent(new Event('pointerdown', { bubbles: true })));
    await rendered();
    expect(root.classList.contains('drawer-open')).toBe(true);
    await click('[data-action="icon-strip-task-manager"]');
    await flush();
    expect(root.classList.contains('drawer-open')).toBe(false);
    expect(root.querySelector('.task-manager')).not.toBeNull();
    expect(document.activeElement).toBe(root.querySelector('[data-action="list-held-refresh"]'));

    // Opening the drawer from a status icon while Task Manager is open and pressing Escape restores focus to a visible control.
    const progressIcon = root.querySelector<HTMLButtonElement>('.icon-strip [data-group="progress"]')!;

    progressIcon.focus();
    await click('.icon-strip [data-group="progress"]');
    expect(root.classList.contains('drawer-open')).toBe(true);
    const row = root.querySelector<HTMLElement>('.side .row')!;

    row.focus();
    act(() => void row.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
    await rendered();
    expect(root.classList.contains('drawer-open')).toBe(false);
    expect(document.activeElement).toBe(progressIcon);
    page.close();
  });

  it('integrates Task Manager with phone browser Back, Back button, and focus restoration', async () => {
    const originalWidth = window.innerWidth;

    window.innerWidth = 390;
    try {
      const { page, source } = start();

      answers['/held-list'] = { status: 200, body: { held: [] } };
      await hello(source, { groups: [listGroup('progress', [listRow(1)])] });
      expect(document.documentElement.classList.contains('phone')).toBe(true);
      expect(root.classList.contains('listing')).toBe(true);

      // Open Task Manager from the phone bottom bar: pushes a history entry and focuses Refresh.
      await click('[data-action="bottom-bar-task-manager"]');
      await flush();
      expect(root.querySelector('.task-manager')).not.toBeNull();
      expect(root.classList.contains('listing')).toBe(false);
      expect((history.state as Record<string, unknown> | null)?.['volantTaskManager']).toBe(true);
      expect(document.activeElement).toBe(root.querySelector('[data-action="list-held-refresh"]'));

      // Browser/Android Back closes Task Manager and returns focus to More actions on the phone list.
      const popped = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));

      history.back();
      await popped;
      await rendered();
      expect(root.querySelector('.task-manager')).toBeNull();
      expect(root.classList.contains('listing')).toBe(true);
      expect(document.activeElement).toBe(root.querySelector('.side-head .more-actions'));

      // Reopen Task Manager, then close via the phone Back button: pops the history entry and restores focus.
      await click('[data-action="bottom-bar-task-manager"]');
      await flush();
      expect((history.state as Record<string, unknown> | null)?.['volantTaskManager']).toBe(true);
      const poppedBack = new Promise((resolve) => window.addEventListener('popstate', resolve, { once: true }));

      await click('[data-action="task-manager-back"]');
      await poppedBack;
      await rendered();
      expect(root.querySelector('.task-manager')).toBeNull();
      expect((history.state as Record<string, unknown> | null)?.['volantTaskManager']).not.toBe(true);
      expect(document.activeElement).toBe(root.querySelector('.side-head .more-actions'));
      page.close();
    } finally {
      window.innerWidth = originalWidth;
    }
  });

  it('reads the list no more while a Stop waits to be confirmed, and Cancel takes the question away', async () => {
    vi.useFakeTimers();
    const { page, source } = start();
    const row = { session: 's', item: 'gh 8', workItemId: 8, nativeSessionId: 'native', cwd: 'D:/w', state: 'running', idle: '0m', memory: '-', clients: 1, orphan: false, exited: false };
    const reads = () => posts.filter((post) => post.url.endsWith('/held-list')).length;

    answers['/held-list'] = { status: 200, body: { held: [row] } };
    await hello(source);
    await click('[data-action="icon-strip-task-manager"]');
    await vi.advanceTimersByTimeAsync(0);
    await rendered();
    await click('[data-action="list-held-stop"]');
    const asked = reads();

    await vi.advanceTimersByTimeAsync(20000);
    await rendered();
    expect(reads()).toBe(asked);
    await click('[data-action="list-held-cancel"]');
    await vi.advanceTimersByTimeAsync(0);
    await rendered();
    expect(root.querySelector('.held-confirm')).toBeNull();
    expect(reads()).toBe(asked + 1);
    page.close();
  });

  it('switches between Sessions and Server log tabs, rendering LogViewer directly and pausing held-sessions polling on Server log', async () => {
    vi.useFakeTimers();
    const { page, source } = start();
    const reads = () => posts.filter((post) => post.url.endsWith('/held-list')).length;

    answers['/held-list'] = { status: 200, body: { held: [] } };
    answers['/v1/page/server-log?lines=500'] = { status: 200, body: { text: '2026-12-10T10:00:00.000Z info server: ready\n', more: false, limited: false, missing: false, file: 'server.log', size: 43 } };
    await hello(source);
    await click('[data-action="icon-strip-task-manager"]');
    await vi.advanceTimersByTimeAsync(0);
    await rendered();

    const sessionsTab = () => root.querySelector<HTMLButtonElement>('[role="tab"][data-tab="sessions"]')!;
    const logTab = () => root.querySelector<HTMLButtonElement>('[role="tab"][data-tab="log"]')!;

    expect(sessionsTab().getAttribute('aria-selected')).toBe('true');
    expect(logTab().getAttribute('aria-selected')).toBe('false');
    expect(root.querySelector('[data-action="list-held-refresh"]')).not.toBeNull();
    expect(root.querySelector('.server-log')).toBeNull();
    expect(reads()).toBe(1);

    // Switching to Server log renders LogViewer inline, hides Refresh, and pauses held-sessions polling.
    await click('[role="tab"][data-tab="log"]');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(100);
    });
    await rendered();
    expect(sessionsTab().getAttribute('aria-selected')).toBe('false');
    expect(logTab().getAttribute('aria-selected')).toBe('true');
    expect(root.querySelector('[data-action="list-held-refresh"]')).toBeNull();
    expect(root.querySelector('.server-log')).not.toBeNull();
    expect(root.querySelector('.server-log-output')?.textContent).toContain('server: ready');

    const beforeWait = reads();

    await vi.advanceTimersByTimeAsync(15000);
    await rendered();
    expect(reads()).toBe(beforeWait);

    // Switching back to Sessions resumes held-sessions polling and restores Refresh.
    await click('[role="tab"][data-tab="sessions"]');
    await vi.advanceTimersByTimeAsync(0);
    await rendered();
    expect(sessionsTab().getAttribute('aria-selected')).toBe('true');
    expect(root.querySelector('[data-action="list-held-refresh"]')).not.toBeNull();
    expect(root.querySelector('.server-log')).toBeNull();
    expect(reads()).toBe(beforeWait + 1);
    page.close();
  });
});
