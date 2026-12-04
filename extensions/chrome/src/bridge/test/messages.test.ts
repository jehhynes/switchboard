import { afterEach, describe, expect, it, vi } from 'vitest';
import { linkKindRegistry } from '@switchboard/core/linkKinds';
import { githubLinkKinds } from '@switchboard/github/links';
import { startBackground } from '../../background.js';
import { startExternal } from '../../external.js';
import { githubHandlers } from '../../github/background.js';
import { messageListener } from '../messages.js';
import type { MessageHandler } from '../messages.js';

afterEach(() => vi.unstubAllGlobals());

describe('messageListener', () => {
  it('dispatches only owned message types and keeps the handler response channel', () => {
    const respond = vi.fn();
    const sender = {};
    const handler = vi.fn((_message, _sender, reply) => { reply('answered'); return true; });
    const listener = messageListener({ custom: handler });
    const message = { type: 'custom' };
    expect(listener(message, sender, respond)).toBe(true);
    expect(handler).toHaveBeenCalledWith(message, sender, respond);
    expect(respond).toHaveBeenCalledWith('answered');
    for (const input of [null, {}, { type: 1 }, { type: 'toString' }, { type: 'missing' }]) expect(listener(input, sender, respond)).toBe(false);
    expect(handler).toHaveBeenCalledTimes(1);
  });
  it('routes unknown messages to the transport fallback', () => {
    const respond = vi.fn();
    const fallback = vi.fn(() => false);
    expect(messageListener({}, fallback)({ type: 'other' }, {}, respond)).toBe(false);
    expect(fallback).toHaveBeenCalledWith({ type: 'other' }, {}, respond);
  });
});

describe('background handlers', () => {
  it('answers content requests and preserves external refusals through the registered transports', async () => {
    const runtime: MessageHandler<unknown>[] = [];
    const external: MessageHandler<unknown>[] = [];
    vi.stubGlobal('chrome', {
      runtime: {
        getURL: (path: string) => `chrome-extension://test/${path}`,
        onMessage: { addListener: (handler: MessageHandler<unknown>) => runtime.push(handler) },
        onMessageExternal: { addListener: (handler: MessageHandler<unknown>) => external.push(handler) },
      },
      storage: { session: { get: async () => ({}), set: async () => {} } },
      tabs: { onRemoved: { addListener: vi.fn() }, onUpdated: { addListener: vi.fn() } },
      alarms: { create: async () => {}, onAlarm: { addListener: vi.fn() } },
      declarativeNetRequest: { getSessionRules: async () => [], updateSessionRules: async () => {} },
    });
    const fetch = vi.fn(async (url: string) => {
      if (url.endsWith('remote.json')) return Response.json({ origin: 'https://server.example.com' });
      if (url.endsWith('/snoozed')) return Response.json({ urls: ['https://github.com/acme/project/issues/1'] });
      if (url.endsWith('/cards')) return Response.json({ cards: [] });
      if (url.endsWith('/snooze') || url.endsWith('/unsnooze')) return Response.json({ done: true });
      throw new Error(`Unexpected fetch: ${url}`);
    });
    vi.stubGlobal('fetch', fetch);
    startExternal(startBackground(githubHandlers), linkKindRegistry(githubLinkKinds));
    expect(fetch).not.toHaveBeenCalled();
    expect(runtime).toHaveLength(1);
    expect(external).toHaveLength(1);
    const request = (listener: MessageHandler<unknown>, message: unknown, sender = {}): Promise<unknown> => new Promise((respond) => {
      expect(listener(message, sender, respond)).toBe(true);
    });
    expect(await request(runtime[0]!, { type: 'server' })).toEqual({ origin: 'https://server.example.com', page: 'https://server.example.com' });
    expect(await request(runtime[0]!, { type: 'snoozed' })).toEqual(['https://github.com/acme/project/issues/1']);
    expect(await request(runtime[0]!, { type: 'cards' })).toEqual([]);
    expect(await request(runtime[0]!, { type: 'snooze', url: 'https://github.com/acme/project/issues/1', until: null })).toEqual({ done: true });
    expect(await request(runtime[0]!, { type: 'unsnooze', url: 'https://github.com/acme/project/issues/1' })).toEqual({ done: true });
    expect(await request(external[0]!, { type: 'links' }, { origin: 'https://server.example.com' })).toEqual({ links: true });
    expect(await request(external[0]!, { type: 'links' }, { origin: 'https://other.example.com' })).toEqual({ error: 'Only the Switchboard page can ask this.' });
    expect(await request(external[0]!, { type: 'unknown' })).toBeNull();
    for (const type of ['iframe-enable', 'iframe-disable', 'iframe-check', 'iframe-launch']) {
      expect(await request(external[0]!, { type })).toEqual({ error: 'Only the Switchboard page can enable the iframe experiment.' });
    }
  });
});
