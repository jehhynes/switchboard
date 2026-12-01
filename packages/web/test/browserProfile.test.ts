import { describe, expect, it, vi } from 'vitest';
import { removeTemp, stopBrowser } from '../browserProfile.mjs';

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
