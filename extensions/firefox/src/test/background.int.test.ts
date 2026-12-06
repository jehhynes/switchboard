// @vitest-environment node
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import type { MessageHandler } from '../../../chrome/src/bridge/messages.js';

describe('packaged background startup', () => {
  it.each(['chrome', 'firefox'])('registers every %s handler synchronously before the first asynchronous read', async (browser) => {
    const runtime: MessageHandler<unknown>[] = [];
    const external: MessageHandler<unknown>[] = [];
    const removed: unknown[] = [];
    const updated: unknown[] = [];
    const alarms: unknown[] = [];
    const fetch = vi.fn(() => new Promise(() => {}));
    const api = {
      runtime: {
        getURL: (path: string) => `chrome-extension://test/${path}`,
        onMessage: { addListener: (handler: MessageHandler<unknown>) => runtime.push(handler) },
        onMessageExternal: { addListener: (handler: MessageHandler<unknown>) => external.push(handler) },
      },
      storage: { session: {} },
      tabs: {
        onRemoved: { addListener: (handler: unknown) => removed.push(handler) },
        onUpdated: { addListener: (handler: unknown) => updated.push(handler) },
      },
      alarms: { create: async () => {}, onAlarm: { addListener: (handler: unknown) => alarms.push(handler) } },
    };
    const bundle = readFileSync(new URL(`../../../${browser}/dist/background.js`, import.meta.url), 'utf8');
    runInNewContext(bundle, { chrome: api, browser: api, fetch, URL, console });
    expect(fetch).not.toHaveBeenCalled();
    expect(runtime).toHaveLength(1);
    const respond = vi.fn();
    for (const message of [{ type: 'server' }, { type: 'cards' }, { type: 'snoozed' }]) expect(runtime[0]!(message, {}, respond)).toBe(true);
    for (const message of [
      null, { type: 'missing' },
      { type: 'snooze', url: 'https://github.com/acme/project/issues/1', until: null },
      { type: 'unsnooze', url: 'https://github.com/acme/project/issues/1' },
    ]) {
      expect(runtime[0]!(message, {}, respond)).toBe(false);
    }
    if (browser === 'chrome') {
      expect(external).toHaveLength(1);
      expect(removed).toHaveLength(2);
      expect(updated).toHaveLength(2);
      expect(alarms).toHaveLength(1);
      for (const type of ['iframe-shortcut', 'iframe-enable', 'iframe-disable', 'iframe-launch', 'iframe-check', 'links', 'open']) {
        expect(external[0]!(type === 'iframe-shortcut' ? { type, format: 'png' } : { type }, {}, respond)).toBe(true);
      }
      expect(external[0]!({ type: 'iframe-unknown' }, {}, respond)).toBe(false);
    } else {
      expect(external).toHaveLength(0);
      expect(removed).toHaveLength(0);
      expect(updated).toHaveLength(0);
      expect(alarms).toHaveLength(0);
    }
    expect(respond).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});
