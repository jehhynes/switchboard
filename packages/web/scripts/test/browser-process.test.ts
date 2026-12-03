import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { launchBrowser, removeTemp, stopBrowser, undeclaredAnswer } from '../browser-process.mjs';

/** A spawned browser: `pid` is undefined for one that failed to start, as Node leaves it. */
class FakeBrowser extends EventEmitter {
  exitCode: number | null = null;
  signalCode: string | null = null;
  constructor(readonly pid: number | undefined, readonly kill: () => boolean = () => true) {
    super();
  }
}

/** Launches with `child` as the spawned browser. */
const launchWith = (child: FakeBrowser) => launchBrowser('chrome', ['--headless=new'], { spawn: () => child as never });

/** Whether `promise` has settled once pending callbacks ran. */
async function settled(promise: Promise<unknown>): Promise<boolean> {
  let done = false;
  void promise.then(() => { done = true; });
  await new Promise((resolve) => setImmediate(resolve));
  return done;
}

describe("starting a check's browser", () => {
  it('settles when the browser cannot start, with an error naming the command, and stops without taskkill', async () => {
    const child = new FakeBrowser(undefined);
    const run = vi.fn();
    const launch = launchWith(child);

    expect(await settled(launch.exited)).toBe(false);
    child.emit('error', Object.assign(new Error('spawn chrome ENOENT'), { code: 'ENOENT' }));
    await launch.exited;
    expect(launch.ended?.message).toBe('chrome could not start: ENOENT');
    await stopBrowser(launch.browser, launch.exited, { platform: 'win32', run });
    expect(run).not.toHaveBeenCalled();
  });

  it('settles when spawning the browser throws, as for a file that is not a program, and stops at once', async () => {
    const launch = launchBrowser('notes.txt', [], { spawn: () => { throw Object.assign(new Error('spawn EFTYPE'), { code: 'EFTYPE' }); } });

    await launch.exited;
    expect(launch.browser).toBeNull();
    expect(launch.ended?.message).toBe('notes.txt could not start: EFTYPE');
    await expect(stopBrowser(launch.browser, launch.exited)).resolves.toBeUndefined();
  });

  it('settles on the browser exiting, with its exit code', async () => {
    const child = new FakeBrowser(4321);
    const launch = launchWith(child);

    child.emit('exit', 3, null);
    await launch.exited;
    expect(launch.ended?.message).toBe('chrome exited with 3');
  });

  it('settles on close alone, as when the browser emits no exit', async () => {
    const child = new FakeBrowser(4321);
    const launch = launchWith(child);

    expect(await settled(launch.exited)).toBe(false);
    expect(launch.ended).toBeNull();
    child.emit('close', null, 'SIGKILL');
    await launch.exited;
    expect(launch.ended?.message).toBe('chrome exited with SIGKILL');
  });

  it('keeps the launch error when exit and close follow it', async () => {
    const child = new FakeBrowser(undefined);
    const launch = launchWith(child);

    child.emit('error', Object.assign(new Error('spawn chrome EACCES'), { code: 'EACCES' }));
    child.emit('exit', -4058, null);
    child.emit('close', -4058, null);
    await launch.exited;
    expect(launch.ended?.message).toBe('chrome could not start: EACCES');
  });

  it('does not settle on an error from a browser that started, such as a failed kill', async () => {
    const child = new FakeBrowser(4321);
    const launch = launchWith(child);

    child.emit('error', Object.assign(new Error('kill EPERM'), { code: 'EPERM' }));
    expect(await settled(launch.exited)).toBe(false);
    expect(launch.ended).toBeNull();
  });
});

describe("ending a check's browser", () => {
  it('ends the whole process tree on Windows and waits for the browser to exit', async () => {
    const calls: string[] = [];
    const run = vi.fn((command: string) => { calls.push(command); });
    const browser = { pid: 4321, exitCode: null, signalCode: null, kill: vi.fn(() => { calls.push('kill'); return true; }) };
    let exit!: () => void;
    let stopped = false;
    const stopping = stopBrowser(browser, new Promise<void>((done) => { exit = done; }), { platform: 'win32', run }).then(() => { stopped = true; });

    await Promise.resolve();
    expect(run).toHaveBeenCalledWith('taskkill', ['/pid', '4321', '/t', '/f'], { stdio: 'ignore' });
    // taskkill finds the tree only while the browser at its root still runs.
    expect(calls).toEqual(['taskkill', 'kill']);
    expect(stopped).toBe(false);
    exit();
    await stopping;
    expect(stopped).toBe(true);
  });

  it('warns naming the process and returns when the kill fails, instead of waiting for an exit that never comes', async () => {
    const warn = vi.fn();
    const child: FakeBrowser = new FakeBrowser(4321, () => {
      child.emit('error', Object.assign(new Error('kill EPERM'), { code: 'EPERM' }));
      return false;
    });
    const launch = launchWith(child);

    expect(await settled(stopBrowser(launch.browser, launch.exited, { platform: 'linux', warn }))).toBe(true);
    expect(warn).toHaveBeenCalledWith('warning: could not stop the browser, process 4321 (EPERM); end it by hand.');
    expect(child.listenerCount('error')).toBe(1);
  });

  it('kills only the browser elsewhere, and runs no taskkill for a browser that already exited', async () => {
    const run = vi.fn();
    const browser = { pid: 4321, exitCode: null, signalCode: null, kill: vi.fn(() => true) };

    await stopBrowser(browser, Promise.resolve(), { platform: 'linux', run });
    expect(browser.kill).toHaveBeenCalledOnce();
    await stopBrowser({ ...browser, exitCode: 0 }, Promise.resolve(), { platform: 'win32', run });
    expect(run).not.toHaveBeenCalled();
  });
});

describe("removing a check's temp folder", () => {
  it('removes the folder with 20 retries 250 ms apart', () => {
    const rm = vi.fn();
    const warn = vi.fn();

    removeTemp('C:/tmp/sb-fade-check-a', { rm, warn });
    expect(rm).toHaveBeenCalledWith('C:/tmp/sb-fade-check-a', { recursive: true, force: true, maxRetries: 20, retryDelay: 250 });
    expect(warn).not.toHaveBeenCalled();
  });

  it('warns naming the folder and returns when the removal still throws EPERM', () => {
    const warn = vi.fn();
    const rm = () => { throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' }); };

    expect(() => removeTemp('C:/tmp/sb-fade-check-a', { rm, warn })).not.toThrow();
    expect(warn).toHaveBeenCalledWith('warning: could not remove C:/tmp/sb-fade-check-a (EPERM); delete it by hand.');
  });
});

describe("a check's watch for answers the declarations refuse", () => {
  /** A DevTools `Runtime.consoleAPICalled` event of the page's `console[type](text)`. */
  const logged = (type: string, text: string) => ({ method: 'Runtime.consoleAPICalled', params: { type, args: [{ type: 'string', value: text }], executionContextId: 1, timestamp: 1 } });

  it("takes the page's warnings of an answer or an event in another form, and nothing else", () => {
    const answer = 'Switchboard: /v1/conversation/select answered in another form: scopeGen: Expected a number.';
    const event = 'Switchboard: the server sent an event in another form: list: groups: Expected a list.';

    expect(undeclaredAnswer(logged('warning', answer))).toBe(answer);
    expect(undeclaredAnswer(logged('warning', event))).toBe(event);
    expect(undeclaredAnswer(logged('warning', 'Switchboard: /v1/conversation/select answered 409: That work item is gone.'))).toBeNull();
    expect(undeclaredAnswer(logged('warning', 'Switchboard: /v1/conversation/page-focus failed: TimeoutError: That took too long.'))).toBeNull();
    expect(undeclaredAnswer(logged('log', answer))).toBeNull();
    expect(undeclaredAnswer({ id: 3, result: { result: { value: answer } } } as never)).toBeNull();
  });
});
