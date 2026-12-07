import { rendered } from '../../test/rendered.js';
import { describe, expect, it, vi } from 'vitest';
import { act } from 'preact/test-utils';
import { posts, answers, root, start, flush, click, review, hello, header, orphans } from '../../list/test/listHeaderFixtures.js';

describe('heldSessions', () => {

  it('lists held sessions from both entry points, confirms Stop, refreshes, and shows server refusals verbatim', async () => {
    const { page, source } = start(false);
    const orphan = { session: 'orphan', item: 'No work item', nativeSessionId: '-', cwd: 'D:/scratch/<folder>', state: 'live', idle: '2h 5m', memory: '128 MB', clients: 0, orphan: true, exited: false };
    const owned = { ...orphan, session: 'owned', item: 'gh 8', nativeSessionId: 'native-8', state: 'idle', clients: 2, orphan: false };
    let list!: () => void;

    answers['/held-list'] = { status: 200, body: { held: [orphan, owned, { ...owned, session: 'exited', state: 'exited', exited: true }] }, wait: new Promise<void>((resolve) => (list = resolve)) };
    await hello(source, { header: header({ notices: [orphans] }) });
    await click('.more-actions');
    await click('[data-action="list-later-held"]');
    expect(root.querySelector('.held-dialog')?.textContent).toContain('Loading…');
    list();
    await flush();
    expect(root.querySelectorAll('.held-row')).toHaveLength(3);
    expect([...root.querySelectorAll('.held-row dd')].slice(0, 8).map((cell) => cell.textContent)).toEqual(['No work item', 'orphan', '-', 'D:/scratch/<folder>', 'live', '2h 5m', '128 MB', '0']);
    expect(root.querySelector('.held-row dd[title="D:/scratch/<folder>"]')?.children).toHaveLength(0);
    // Labelled as `server.js holder list` heads its columns, naming no provider, since a held terminal can be any provider's.
    expect([...root.querySelectorAll('.held-row')[1]!.querySelectorAll('dl > div')].map((pair) => [pair.querySelector('dt')?.textContent, pair.querySelector('dd')?.textContent])).toEqual([
      ['Work item', 'gh 8'],
      ['Switchboard ID', 'owned'],
      ['Agent ID', 'native-8'],
      ['Folder', 'D:/scratch/<folder>'],
      ['State', 'idle'],
      ['Idle', '2h 5m'],
      ['Memory', '128 MB'],
      ['Terminals', '2'],
    ]);
    // A row's only action is Stop: a held session opens on the page, in its work item's Console tab.
    expect([...root.querySelectorAll('.held-row .dialog-button')].map((button) => button.textContent)).toEqual(['Stop', 'Stop', 'Stop']);
    expect(root.querySelector<HTMLButtonElement>('[data-action="list-held-stop"][data-id="exited"]')!.disabled).toBe(true);
    // An exited session has nothing to stop: its disabled Stop asks nothing.
    await click('[data-action="list-held-stop"][data-id="exited"]');
    expect(root.querySelector('.held-confirm')).toBeNull();
    await click('[data-action="list-held-stop"][data-id="orphan"]');
    expect(root.querySelector('.held-confirm .dialog-title')?.textContent).toBe('Stop held session orphan?');
    expect(root.querySelector('.held-confirm .dialog-detail')?.textContent).toBe("Session orphan in D:/scratch/<folder>. Its process ends and anything it is doing stops.");
    expect(document.activeElement?.textContent).toBe('Cancel');
    await click('[data-action="list-held-cancel"]');
    await flush();
    expect(posts.some((post) => post.url.endsWith('/held-stop'))).toBe(false);
    await click('[data-action="list-held-stop"][data-id="owned"]');
    expect(root.querySelector('.held-confirm .dialog-title')?.textContent).toBe('Stop the held session of gh 8?');
    answers['/held-stop'] = { status: 404, body: { error: 'No held session owned.' } };
    await click('[data-action="list-held-confirm"]');
    await vi.waitFor(() => expect(root.querySelector('.dialog-error')?.textContent).toBe('No held session owned.'));
    await click('[data-action="list-held-stop"][data-id="orphan"]');
    answers['/held-stop'] = { status: 200, body: { stopped: 'orphan' } };
    answers['/held-list'] = { status: 200, body: { held: [] } };
    await click('[data-action="list-held-confirm"]');
    await vi.waitFor(() => expect(root.querySelector('.held-dialog')?.textContent).toContain('No held sessions. They appear here while they run.'));
    expect(posts.filter((post) => post.url.endsWith('/held-stop')).map((post) => post.body['id'])).toEqual(['owned', 'orphan']);
    expect(root.querySelector('.held-dialog')?.textContent).toContain('Stopped held session orphan.');
    expect(root.querySelector('.held-dialog')?.textContent).toContain('No held sessions. They appear here while they run.');
    await click('#list-dialog .dialog-close');
    await review();
    await flush();
    expect(root.querySelector('.held-dialog')).not.toBeNull();
    page.close();
  });

  it('refreshes held state while open, preserves focus, and ignores answers after closing', async () => {
    vi.useFakeTimers();
    const { page, source } = start();
    const row = { session: 's', item: 'gh 8', nativeSessionId: 'native', cwd: 'D:/w', state: 'running', idle: '0m', memory: '-', clients: 1, orphan: false, exited: false };
    answers['/held-list'] = { status: 200, body: { held: [row] } };
    await hello(source);
    await click('.more-actions'); await click('[data-action="list-later-held"]');
    await vi.advanceTimersByTimeAsync(0);
    await rendered();
    const button = root.querySelector<HTMLElement>('[data-action="list-held-stop"]')!;
    button.focus();
    await rendered();
    answers['/held-list'] = { status: 200, body: { held: [{ ...row, state: 'idle', clients: 0 }] } };
    await vi.advanceTimersByTimeAsync(5000);
    await rendered();
    expect(root.querySelector('.held-row')?.textContent).toContain('idle');
    expect(document.activeElement).toBe(button);
    let refreshDone: () => void = () => {};
    answers['/held-list'] = { status: 200, body: { held: [row] }, wait: new Promise<void>((resolve) => { refreshDone = resolve; }) };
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
    answers['/held-list'] = { status: 200, body: { held: [] }, wait: new Promise<void>((resolve) => { release = resolve; }) };
    await click('[data-action="list-held-refresh"]');
    await click('#list-dialog .dialog-close');
    release();
    await vi.advanceTimersByTimeAsync(10000);
    await rendered();
    expect(root.querySelector('.held-dialog')).toBeNull();
    page.close();
  });

  it('drops a list started before Stop and refreshes after that action', async () => {
    vi.useFakeTimers();
    const { page, source } = start();
    const row = { session: 's', item: 'No work item', nativeSessionId: '-', cwd: 'D:/w', state: 'live', idle: '0m', memory: '-', clients: 0, orphan: true, exited: false };
    answers['/held-list'] = { status: 200, body: { held: [row] } };
    await hello(source, { header: header({ notices: [orphans] }) });
    await review();
    await vi.advanceTimersByTimeAsync(0);
    await rendered();
    let release: () => void = () => {};
    answers['/held-list'] = { status: 200, body: { held: [row] }, wait: new Promise<void>((resolve) => { release = resolve; }) };
    await vi.advanceTimersByTimeAsync(5000);
    await rendered();
    await click('[data-action="list-held-stop"]');
    answers['/held-stop'] = { status: 200, body: { stopped: 's' } };
    await click('[data-action="list-held-confirm"]');
    await vi.advanceTimersByTimeAsync(0);
    await rendered();
    expect(root.querySelector('.held-dialog')?.textContent).toContain('Stopped held session s.');
    expect(root.querySelector<HTMLButtonElement>('[data-action="list-held-stop"]')!.disabled).toBe(false);
    answers['/held-list'] = { status: 200, body: { held: [] } };
    release();
    await vi.advanceTimersByTimeAsync(0);
    await rendered();
    expect(root.querySelector('.held-row')).toBeNull();
    expect(root.querySelector('.held-dialog')?.textContent).toContain('No held sessions.');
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
    answers['/held-list'] = { status: 200, body: { held: [] }, wait: new Promise<void>((resolve) => { release = resolve; }) };
    await click('[data-action="list-held-refresh"]');
    await click('#list-dialog .dialog-close');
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
    answers['/held-list'] = { status: 200, body: { held: [] }, wait: new Promise<void>((resolve) => { release = resolve; }) };
    await hello(source);
    await click('.more-actions'); await click('[data-action="list-later-held"]');
    page.close();
    release();
    await vi.advanceTimersByTimeAsync(20000);
    await rendered();
    expect(posts.filter((post) => post.url.endsWith('/held-list'))).toHaveLength(1);
    expect(root.querySelector('.held-dialog')).toBeNull();
  });

  it('closes More actions and gives Close the focus when it opens', async () => {
    const { page, source } = start();
    answers['/held-list'] = { status: 200, body: { held: [] } };
    await hello(source);
    await click('.more-actions');
    await click('[data-action="list-later-held"]');
    expect(root.querySelector('.more-menu')).toBeNull();
    expect(document.activeElement).toBe(root.querySelector('#list-dialog .dialog-close'));
    await flush();
    page.close();
  });

  it('reads the list no more while a Stop waits to be confirmed, and Cancel takes the question away', async () => {
    vi.useFakeTimers();
    const { page, source } = start();
    const row = { session: 's', item: 'gh 8', nativeSessionId: 'native', cwd: 'D:/w', state: 'running', idle: '0m', memory: '-', clients: 1, orphan: false, exited: false };
    const reads = () => posts.filter((post) => post.url.endsWith('/held-list')).length;
    answers['/held-list'] = { status: 200, body: { held: [row] } };
    await hello(source);
    await click('.more-actions'); await click('[data-action="list-later-held"]');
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
});
