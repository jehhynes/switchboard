import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { EXTENSION_PORT as SERVER_EXTENSION_PORT } from '@switchboard/core';
import { IFRAME, SNOOZED } from '@switchboard/core/extensionRoutes';
import { describe, expect, it, vi } from 'vitest';
import { EXTENSION_PORT, LOCAL_ROUTES, readLocalPage, readRoutes, readSnoozed, remoteRoutes } from '../server.js';
import { atDeadline, hungServer, stalledServer } from '../../test/deadline.js';

const reply = (status: number, body: string) => async () => new Response(body, { status });

describe('readSnoozed', () => {
  it('reads the URL list from the server\'s extension port', async () => {
    const fetchUrl = vi.fn(reply(200, '{"urls":["https://github.com/o/r/issues/1"]}'));

    expect(await readSnoozed(fetchUrl)).toEqual(['https://github.com/o/r/issues/1']);
    expect(fetchUrl).toHaveBeenCalledExactlyOnceWith('http://127.0.0.1:47615/snoozed', expect.any(AbortSignal));
  });

  it('returns null for a failed request, an error status or another body, warning of a body its declaration refuses', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    expect(await readSnoozed(async () => Promise.reject(new TypeError('Failed to fetch')))).toBeNull();
    expect(await readSnoozed(reply(404, '{"urls":[]}'))).toBeNull();
    expect(await readSnoozed(reply(200, 'not json'))).toBeNull();
    expect(await readSnoozed(reply(200, 'null'))).toBeNull();
    expect(await readSnoozed(reply(200, '{"urls":[1]}'))).toBeNull();
    expect(await readSnoozed(reply(200, '{}'))).toBeNull();
    expect(warn.mock.calls).toEqual([
      ['Switchboard: /v1/browser/snoozed answered in another form: Expected an object.'],
      ['Switchboard: /v1/browser/snoozed answered in another form: urls: [0] Expected text.'],
      ['Switchboard: /v1/browser/snoozed answered in another form: urls: Expected a list.'],
    ]);
    warn.mockRestore();
  });

  it('returns null at its route\'s deadline when the server does not answer or stops mid-answer, aborting the fetch', async () => {
    vi.useFakeTimers();

    try {
      const signals: AbortSignal[] = [];

      expect(await atDeadline(readSnoozed(hungServer(signals)), SNOOZED.timeoutMs)).toEqual({ before: 'pending', at: null });
      expect(await atDeadline(readSnoozed(stalledServer(signals)), SNOOZED.timeoutMs)).toEqual({ before: 'pending', at: null });
      expect(signals.map((signal) => signal.aborted)).toEqual([true, true]);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads the server through the page\'s origin for a copy another computer\'s server gave (PRD R121)', async () => {
    const fetchUrl = vi.fn(reply(200, '{"urls":[]}'));

    expect(await readSnoozed(fetchUrl, remoteRoutes('https://pc.tail.ts.net'))).toEqual([]);
    expect(fetchUrl).toHaveBeenCalledExactlyOnceWith('https://pc.tail.ts.net/v1/browser/snoozed', expect.any(AbortSignal));
    expect(remoteRoutes('https://pc.tail.ts.net')).toEqual({ origin: 'https://pc.tail.ts.net', snoozed: 'https://pc.tail.ts.net/v1/browser/snoozed', cards: 'https://pc.tail.ts.net/v1/browser/cards', snooze: 'https://pc.tail.ts.net/v1/browser/snooze', unsnooze: 'https://pc.tail.ts.net/v1/browser/unsnooze' });
  });

  it('takes the remote routes from remote.json only for an HTTPS origin, and the loopback ones otherwise', async () => {
    const url = 'chrome-extension://id/remote.json';
    const fetchUrl = vi.fn(reply(200, '{"origin":"https://PC.tail.ts.net"}'));

    expect(await readRoutes(fetchUrl, url)).toEqual({ origin: 'https://pc.tail.ts.net', snoozed: 'https://pc.tail.ts.net/v1/browser/snoozed', cards: 'https://pc.tail.ts.net/v1/browser/cards', snooze: 'https://pc.tail.ts.net/v1/browser/snooze', unsnooze: 'https://pc.tail.ts.net/v1/browser/unsnooze' });
    expect(fetchUrl).toHaveBeenCalledExactlyOnceWith(url);
    // The build loaded from dist has no remote.json, which Chrome fails to fetch.
    expect(await readRoutes(async () => Promise.reject(new TypeError('Failed to fetch')), url)).toBe(LOCAL_ROUTES);
    expect(await readRoutes(reply(404, ''), url)).toBe(LOCAL_ROUTES);
    expect(await readRoutes(reply(200, 'not json'), url)).toBe(LOCAL_ROUTES);

    for (const origin of ['http://pc.tail.ts.net', 'https://pc.tail.ts.net/path', 'https://pc.tail.ts.net:8443', 'https://user@pc.tail.ts.net', 'javascript:alert(1)', '']) {
      expect(await readRoutes(reply(200, JSON.stringify({ origin })), url)).toBe(LOCAL_ROUTES);
    }

    expect(LOCAL_ROUTES.origin).toBeNull();
  });

  it('uses the server\'s port, which the manifest permits', () => {
    const manifest = JSON.parse(readFileSync(join(import.meta.dirname, '../..', 'manifest.json'), 'utf8'));

    expect(EXTENSION_PORT).toBe(SERVER_EXTENSION_PORT);
    expect(manifest.host_permissions).toEqual(['http://*/*', 'https://*/*']);
  });
});

describe('readLocalPage (PRD R69)', () => {
  it("names this computer's page by the first origin the server's /iframe vouches for", async () => {
    const fetchUrl = vi.fn(reply(200, '{"enabled":false,"origins":["http://127.0.0.1:47616","http://localhost:47616"]}'));

    expect(await readLocalPage(fetchUrl)).toBe('http://127.0.0.1:47616');
    expect(fetchUrl).toHaveBeenCalledExactlyOnceWith('http://127.0.0.1:47615/iframe', expect.any(AbortSignal));
  });

  it('returns null without a server, for an error status, and for an origin that is not loopback http', async () => {
    expect(await readLocalPage(async () => Promise.reject(new TypeError('Failed to fetch')))).toBeNull();
    expect(await readLocalPage(reply(503, '{"origins":["http://127.0.0.1:47616"]}'))).toBeNull();
    expect(await readLocalPage(reply(200, '{"enabled":true,"origins":[]}'))).toBeNull();
    expect(await readLocalPage(reply(200, '{"enabled":true,"origins":["https://evil.example"]}'))).toBeNull();
    // A page port's answer names no origins.
    expect(await readLocalPage(reply(200, '{"enabled":true}'))).toBeNull();
    expect(await readLocalPage(reply(200, 'not json'))).toBeNull();
  });

  it("returns null at its route's deadline when the server does not answer or stops mid-answer, aborting the fetch", async () => {
    vi.useFakeTimers();

    try {
      const signals: AbortSignal[] = [];

      expect(await atDeadline(readLocalPage(hungServer(signals)), IFRAME.timeoutMs)).toEqual({ before: 'pending', at: null });
      expect(await atDeadline(readLocalPage(stalledServer(signals)), IFRAME.timeoutMs)).toEqual({ before: 'pending', at: null });
      expect(signals.map((signal) => signal.aborted)).toEqual([true, true]);
    } finally {
      vi.useRealTimers();
    }
  });
});
