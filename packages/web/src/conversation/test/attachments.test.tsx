import { describe, expect, it, vi } from 'vitest';
import { mount } from '../../shell/island.js';
import { AttachedFiles, attachments } from '../attachments.js';
import type { Attached } from '../attachments.js';
import { Store } from '../../shell/store.js';

const file = (id: number, name: string, path: string | null, image = false): Attached => ({ id, name, path, image, abort: null });
/** Draws the chips into host's list, which it answers. */
const drawChips = (host: HTMLElement, files: Attached[], onRemove: (id: number) => void): HTMLElement => {
  mount(host, <AttachedFiles files={files} onRemove={onRemove} />);
  return host.querySelector<HTMLElement>('.attachments')!;
};
const timers = { setTimeout: (run: () => void, ms: number) => setTimeout(run, ms), clearTimeout: (timer: unknown) => clearTimeout(timer as ReturnType<typeof setTimeout>) };

describe('attachment chips', () => {
  it('shows a file name with markup as text, in the chip, its tooltip and its remove label', () => {
    const host = document.createElement('div');
    const name = '<img src=x onerror="alert(1)">.png';

    drawChips(host, [file(1, name, 'C:/Temp/pasted.png', true)], () => {});
    expect(host.querySelector('img')).toBeNull();
    expect(host.querySelector('.attachment-name')!.textContent).toBe(name);
    expect(host.querySelector('.attachment')!.getAttribute('title')).toBe(name);
    expect(host.querySelector('.attachment-remove')!.getAttribute('aria-label')).toBe(`Remove ${name}`);
  });

  it('keeps a chip whose file arrived, swapping its spinner for its icon, hides the host with no files, and removes by ID', () => {
    const host = document.createElement('div');
    const removed: number[] = [];
    const uploading = file(7, 'notes.txt', null);

    drawChips(host, [uploading, file(8, 'shot.png', 'C:/Temp/shot.png', true)], (id) => removed.push(id));
    const chip = host.querySelector('.attachment')!;

    expect(host.querySelector<HTMLElement>('.attachments')!.hidden).toBe(false);
    expect(chip.getAttribute('title')).toBe('Attaching notes.txt…');
    expect(chip.querySelector('.codicon')!.className).toBe('codicon codicon-loading codicon-modifier-spin');

    drawChips(host, [{ ...uploading, path: 'C:/Temp/notes.txt' }, file(8, 'shot.png', 'C:/Temp/shot.png', true)], (id) => removed.push(id));
    expect(host.querySelector('.attachment')).toBe(chip);
    expect(chip.querySelector('.codicon')!.className).toBe('codicon codicon-file');
    expect(chip.getAttribute('title')).toBe('notes.txt');

    host.querySelectorAll<HTMLButtonElement>('.attachment-remove')[1]!.click();
    expect(removed).toEqual([8]);

    drawChips(host, [], () => {});
    expect(host.querySelector<HTMLElement>('.attachments')!.hidden).toBe(true);
    expect(host.querySelector('.attachments')!.childNodes).toHaveLength(0);
  });
});

describe('attachment uploads', () => {
  it('retries one failed browser request and keeps the attached file when the server answers', async () => {
    localStorage.clear();
    const fetch = vi.fn()
      .mockRejectedValueOnce(new TypeError('Load failed'))
      .mockResolvedValueOnce(new Response(JSON.stringify({ path: 'C:/Temp/shot.png', image: true }), { status: 200 }));
    const refused = vi.fn();
    const files = attachments(new Store(), { ...timers, fetch, refused, expired: vi.fn() });
    const paths: Array<string | null> = [];

    files.load(1);
    files.subscribe((next) => paths.push(next.get(1)?.[0]?.path ?? null));
    expect(files.add(1, 'page-1', 3, [new File(['picture'], 'shot.png', { type: 'image/png' })])).toEqual([]);
    await vi.waitFor(() => expect(files.of(1)[0]?.path).toBe('C:/Temp/shot.png'));
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(fetch.mock.calls[1]![0]).toBe(`${fetch.mock.calls[0]![0]}&retry=1`);
    expect(fetch.mock.calls[0]![1].body).toBe(fetch.mock.calls[1]![1].body);
    expect(refused).not.toHaveBeenCalled();
    // Its subscribers hear of the chip at once and of its file once the server took it.
    expect(paths).toEqual([null, 'C:/Temp/shot.png']);
  });

  it('reports the failure and removes the chip after two failed browser requests', async () => {
    localStorage.clear();
    const fetch = vi.fn().mockRejectedValue(new TypeError('Load failed'));
    const refused = vi.fn();
    const files = attachments(new Store(), { ...timers, fetch, refused, expired: vi.fn() });

    files.add(1, 'page-1', 3, [new File(['picture'], 'shot.png', { type: 'image/png' })]);
    await vi.waitFor(() => expect(refused).toHaveBeenCalledOnce());
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(files.of(1)).toEqual([]);
    expect(refused).toHaveBeenCalledWith(1, 'shot.png was not attached: the server did not answer (TypeError: Load failed).');
  });

  it('does not retry a server refusal', async () => {
    localStorage.clear();
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: 'unauthorized' }), { status: 401 }));
    const refused = vi.fn();
    const expired = vi.fn();
    const files = attachments(new Store(), { ...timers, fetch, refused, expired });

    files.add(1, 'page-1', 3, [new File(['picture'], 'shot.png', { type: 'image/png' })]);
    await vi.waitFor(() => expect(refused).toHaveBeenCalledOnce());
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(expired).toHaveBeenCalledOnce();
    expect(files.of(1)).toEqual([]);
  });

  it('keeps the attached file when the device cannot store it', async () => {
    localStorage.clear();
    const setItem = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
    });

    try {
      const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ path: 'C:/Temp/shot.png', image: true }), { status: 200 }));
      const refused = vi.fn();
      const files = attachments(new Store(), { ...timers, fetch, refused, expired: vi.fn() });

      files.add(1, 'page-1', 3, [new File(['picture'], 'shot.png', { type: 'image/png' })]);
      await vi.waitFor(() => expect(files.of(1)[0]?.path).toBe('C:/Temp/shot.png'));
      expect(setItem).toHaveBeenCalled();
      expect(files.of(1)).toMatchObject([{ name: 'shot.png', path: 'C:/Temp/shot.png', image: true }]);
      expect(refused).not.toHaveBeenCalled();
      expect(files.remove(1, files.of(1)[0]!.id)).toBe(true);
      expect(files.of(1)).toEqual([]);
    } finally {
      setItem.mockRestore();
    }
  });

  it('drops the chip when the server answers in a form the declaration does not read', async () => {
    localStorage.clear();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ path: 7 }), { status: 200 }));
    const refused = vi.fn();
    const files = attachments(new Store(), { ...timers, fetch, refused, expired: vi.fn() });

    try {
      files.add(1, 'page-1', 3, [new File(['picture'], 'shot.png', { type: 'image/png' })]);
      await vi.waitFor(() => expect(refused).toHaveBeenCalledOnce());
      expect(refused).toHaveBeenCalledWith(1, 'That did not work. Try again.');
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('/v1/conversation/upload answered in another form'));
      expect(files.of(1)).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });

  it('gives up on an upload the server does not answer within its deadline', async () => {
    localStorage.clear();
    const deadlines: Array<() => void> = [];
    const fetch = vi.fn(() => new Promise<Response>(() => {}));
    const refused = vi.fn();
    const files = attachments(new Store(), { fetch, setTimeout: (run) => deadlines.push(run), clearTimeout: () => {}, refused, expired: vi.fn() });

    files.add(1, 'page-1', 3, [new File(['picture'], 'shot.png', { type: 'image/png' })]);
    await vi.waitFor(() => expect(deadlines).toHaveLength(1));
    deadlines[0]!();
    await vi.waitFor(() => expect(refused).toHaveBeenCalledOnce());
    expect(refused).toHaveBeenCalledWith(1, 'shot.png was not attached: the server did not answer (TimeoutError: That took too long.).');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(files.of(1)).toEqual([]);
  });

  it('does not retry a request after its chip was removed', async () => {
    localStorage.clear();
    let fail!: (error: TypeError) => void;
    const fetch = vi.fn(() => new Promise<Response>((_resolve, reject) => { fail = reject; }));
    const refused = vi.fn();
    const files = attachments(new Store(), { ...timers, fetch, refused, expired: vi.fn() });

    files.add(1, 'page-1', 3, [new File(['picture'], 'shot.png', { type: 'image/png' })]);
    const id = files.of(1)[0]!.id;

    expect(files.remove(1, id)).toBe(true);
    fail(new TypeError('Load failed'));
    await new Promise((resolve) => setImmediate(resolve));
    expect(files.of(1)).toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(refused).not.toHaveBeenCalled();
  });

  it("reads the files this device kept for a work item the first time it is shown, another tab's files kept meanwhile included", async () => {
    localStorage.clear();
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ path: 'C:/Temp/notes.txt', image: false }), { status: 200 }));
    const other = attachments(new Store(), { ...timers, fetch, refused: vi.fn(), expired: vi.fn() });
    // This tab started before the other kept its file.
    const files = attachments(new Store(), { ...timers, fetch, refused: vi.fn(), expired: vi.fn() });

    other.add(4, 'page-1', 3, [new File(['notes'], 'notes.txt', { type: 'text/plain' })]);
    await vi.waitFor(() => expect(other.of(4)[0]?.path).toBe('C:/Temp/notes.txt'));
    expect(files.of(4)).toEqual([]);
    files.load(4);
    expect(files.of(4)).toMatchObject([{ name: 'notes.txt', path: 'C:/Temp/notes.txt', image: false, abort: null }]);
    expect(files.of(1)).toEqual([]);

    // Removed here, it is no longer kept for the next tab.
    expect(files.remove(4, files.of(4)[0]!.id)).toBe(true);

    const next = attachments(new Store(), { ...timers, fetch, refused: vi.fn(), expired: vi.fn() });

    next.load(4);
    expect(next.of(4)).toEqual([]);
  });

  it('keeps a file the server is still taking out of what the device keeps', () => {
    localStorage.clear();
    const files = attachments(new Store(), { ...timers, fetch: vi.fn(() => new Promise<Response>(() => {})), refused: vi.fn(), expired: vi.fn() });
    const next = attachments(new Store(), { ...timers, fetch: vi.fn(), refused: vi.fn(), expired: vi.fn() });

    files.add(4, 'page-1', 3, [new File(['notes'], 'notes.txt', { type: 'text/plain' })]);
    expect(files.of(4)).toMatchObject([{ name: 'notes.txt', path: null }]);
    next.load(4);
    expect(next.of(4)).toEqual([]);
  });
});
