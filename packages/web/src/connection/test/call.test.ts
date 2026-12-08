import { describe, expect, it, vi } from 'vitest';
import { SETTINGS_CHECK, SETTINGS_READ, SETTINGS_SAVE } from '@switchboard/shared/routes/settingsRoutes';
import { CHANGES, DIFF, FILE_RAW, TREE } from '@switchboard/shared/routes/changeRoutes';
import { call, read, routeUrl } from '../call.js';
import type { Post, Posted } from '../call.js';
import { FAILURE_TEXT } from '../request.js';
import { UNDECLARED } from '../../../scripts/browser-process.mjs';

/** A post that records what it was given and answers `answer`. */
function posting(answer: Posted) {
  const sent: Array<{ name: string; body: Record<string, unknown>; timeout: number }> = [];
  const post: Post = async (name, body, options) => {
    sent.push({ name, body, timeout: options.timeout });
    return answer;
  };

  return { post, sent };
}

describe('the typed client', () => {
  it("posts a route's input under its command name with its deadline and answers the parsed value", async () => {
    const issues = [
      { path: 'sessions.concurrency', message: 'sessions.concurrency must be a whole number from 1 to 10.', scope: 'file' },
      { path: 'playbooks.dev:triage.provider', message: 'playbooks.dev:triage.provider is ignored on a triage playbook.', scope: 'warning' },
    ];
    const { post, sent } = posting({ status: 200, body: { issues } });

    expect(await call(post, SETTINGS_CHECK, { settings: { sessions: {} } })).toEqual({ value: { issues } });
    expect(sent).toEqual([{ name: 'page-settings-check', body: { settings: { sessions: {} } }, timeout: SETTINGS_CHECK.timeoutMs }]);
    expect(SETTINGS_CHECK.timeoutMs).toBeGreaterThan(0);
  });

  it("refuses a check answer with an issue that lacks a path, a message or a known scope", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const issue = { path: 'sources.acme.repo', message: 'sources.acme.repo must be set.', scope: 'source' };

    for (const other of [{ ...issue, path: 3 }, { path: 'sources.acme', scope: 'file' }, { ...issue, scope: 'error' }, null]) {
      expect(await call(posting({ status: 200, body: { issues: [issue, other] } }).post, SETTINGS_CHECK, { settings: {} })).toEqual({ failed: { status: 200, body: { error: FAILURE_TEXT.bad } } });
    }

    expect(await call(posting({ status: 200, body: { issues: [issue] } }).post, SETTINGS_CHECK, { settings: {} })).toEqual({ value: { issues: [issue] } });
    warn.mockRestore();
  });

  it("passes a refusal through with the server's reasons", async () => {
    const refusal = { status: 409, body: { errors: ['settings.json changed on disk after the editor read it.'] } };

    expect(await call(posting(refusal).post, SETTINGS_SAVE, { value: {}, version: 'v1', configDir: 'C:/c' })).toEqual({ failed: refusal });
  });

  it('turns a 200 answer the declaration does not read into a failure, never a value', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const bad = { failed: { status: 200, body: { error: FAILURE_TEXT.bad } } };
    const save = { value: {}, version: 'v1' };

    expect(await call(posting({ status: 200, body: { saved: true } }).post, SETTINGS_SAVE, save)).toEqual(bad);
    expect(await call(posting({ status: 200, body: { saved: false, version: 'v2' } }).post, SETTINGS_SAVE, save)).toEqual(bad);
    expect(await call(posting({ status: 200, body: { errors: 'none' } }).post, SETTINGS_CHECK, { settings: {} })).toEqual(bad);
    expect(await call(posting({ status: 200, body: {} }).post, SETTINGS_READ, {})).toEqual(bad);
    expect(await call(posting({ status: 200, body: { settings: { version: 'v1' }, configDir: 'C:/c' } }).post, SETTINGS_READ, {})).toEqual(bad);
    expect(warn).toHaveBeenCalledWith('Switchboard: /v1/conversation/page-settings-save answered in another form: Expected {saved, version}.');
    warn.mockRestore();
  });

  it("reads Settings' configuration leniently, as the editor did before", async () => {
    const model = { key: 'model', label: 'Model', type: 'text', default: '' };
    const path = { key: 'acmePath', label: 'Path', type: 'path', advanced: true };
    const providerSettings = { acme: { fields: [model, { key: 'x', label: 'X', type: 'map' }, { key: 'y', label: 'Y', type: 'date' }, { key: 7, label: 'Z', type: 'text' }, path], permissionModes: ['auto', 3], launch: { model: 'model' } }, other: 'none' };
    const answer = await call(posting({ status: 200, body: { settings: { path: 'C:/c/settings.json', version: 'v1', value: { sessions: {} }, error: null }, providers: ['claude', 7], providerSettings, configDir: 'C:/c' } }).post, SETTINGS_READ, {});

    expect(answer).toMatchObject({ value: { settings: { path: 'C:/c/settings.json', version: 'v1', value: { sessions: {} }, error: null }, providers: ['claude', ''], inUse: {}, configDir: 'C:/c' } });
    // A provider field the editor cannot draw, a map or one of an unknown type or without a key, is left out.
    expect((answer as { value: { providerSettings: unknown } }).value.providerSettings).toEqual({
      acme: { fields: [model, path], permissionModes: ['auto', ''], launch: { permissionMode: '', model: 'model' } },
      other: { fields: [], permissionModes: [], launch: { permissionMode: '', model: '' } },
    });
  });
});

describe("the typed client's reads", () => {
  const tree = { scopeGen: 3, paths: ['a b.ts', 'src/x.ts'], ignored: ['dist/'], more: false };
  /** Request deps whose fetch records each request and answers `answer`, and whose timers run only when the test runs them. */
  const requesting = (answer: (url: string) => Promise<Response> | Response) => {
    const sent: Array<{ url: string; headers: unknown; credentials: unknown; cache?: unknown }> = [];
    const timers: Array<{ run: () => void; ms: number }> = [];
    const deps = {
      fetch: (async (url: string, init: RequestInit) => {
        sent.push({ url, headers: init.headers, credentials: init.credentials, cache: init.cache });
        return answer(url);
      }) as unknown as typeof fetch,
      setTimeout: (run: () => void, ms: number) => timers.push({ run, ms }),
      clearTimeout: () => {},
    };

    return { deps, sent, timers };
  };
  const responding = (status: number, body: unknown, etag: string | null = null) => ({ status, ok: status >= 200 && status < 300, headers: new Headers(etag === null ? {} : { ETag: etag }), json: async () => body }) as unknown as Response;

  it("addresses a read by its declaration's path, the page key and the given input in order, encoded", () => {
    expect(routeUrl(DIFF, 'pk 1', { path: 'docs/a b&c.md', sides: '0', ws: 'ignore' })).toBe('/v1/conversation/diff?pageKey=pk%201&path=docs%2Fa%20b%26c.md&sides=0&ws=ignore');
    expect(routeUrl(FILE_RAW, 'pk', { path: 'shot.png', side: 'base', from: 'HEAD', to: 'worktree' })).toBe('/v1/conversation/file-raw?pageKey=pk&path=shot.png&side=base&from=HEAD&to=worktree');
  });

  it("reads within the declaration's deadline with the sign-in's cookie and answers the parsed value and its ETag", async () => {
    const { deps, sent, timers } = requesting(() => responding(200, tree, '"t1"'));

    expect(await read(deps, TREE, 'pk', {})).toEqual({ value: tree, etag: '"t1"' });
    expect(sent).toEqual([{ url: '/v1/conversation/tree?pageKey=pk', headers: undefined, credentials: 'same-origin' }]);
    expect(timers.map((one) => one.ms)).toEqual([TREE.timeoutMs]);
  });

  it('sends the ETag it holds and answers unchanged for a 304', async () => {
    const { deps, sent } = requesting(() => responding(304, null));

    expect(await read(deps, TREE, 'pk', {}, '"t1"')).toEqual({ unchanged: true });
    expect(sent[0]!.headers).toEqual({ 'If-None-Match': '"t1"' });
  });

  it("keeps a read out of the browser's cache when asked, as a local file's contents are", async () => {
    const { deps, sent } = requesting(() => responding(200, tree));

    await read(deps, TREE, 'pk', {});
    await read(deps, TREE, 'pk', {}, null, 'no-store');
    expect(sent.map((one) => one.cache)).toEqual([undefined, 'no-store']);
  });

  it("passes a refusal through with the server's reason and its other fields, and says why when the server gave none", async () => {
    const stale = { error: 'The chosen commit is no longer on this branch.', stale: true };

    expect(await read(requesting(() => responding(409, stale)).deps, CHANGES, 'pk', { from: 'a'.repeat(40), to: 'b'.repeat(40) })).toEqual({ failed: { status: 409, body: stale } });
    expect(await read(requesting(() => responding(500, null)).deps, TREE, 'pk', {})).toEqual({ failed: { status: 500, body: { error: 'Switchboard could not load this (status 500). Try again.' } } });
  });

  it('turns a 200 answer the declaration does not read into a failure, never a value', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    for (const body of [{ ...tree, ignored: undefined }, { ...tree, scopeGen: '3' }, [], null]) {
      expect(await read(requesting(() => responding(200, body)).deps, TREE, 'pk', {})).toEqual({ failed: { status: 200, body: { error: FAILURE_TEXT.bad } } });
    }

    expect(warn).toHaveBeenCalledWith('Switchboard: /v1/conversation/tree answered in another form: ignored: Expected a list.');
    warn.mockRestore();
  });

  it("warns of an answer the declaration does not read in the form the web tests' setup and the browser checks watch for", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await call(posting({ status: 200, body: {} }).post, SETTINGS_READ, {});
    await read(requesting(() => responding(200, [])).deps, TREE, 'pk', {});
    await call(posting({ status: 409, body: { error: 'Stale.' } }).post, SETTINGS_READ, {});

    expect(warn.mock.calls.map(([text]) => UNDECLARED.test(String(text)))).toEqual([true, true]);
    warn.mockRestore();
  });

  it('answers no answer, and one past its deadline, as a failure that says the server did not answer', async () => {
    expect(await read(requesting(() => Promise.reject(new TypeError('Failed to fetch'))).deps, TREE, 'pk', {})).toEqual({ failed: { status: 0, body: { error: 'The server did not answer: TypeError: Failed to fetch' } } });

    const { deps, timers } = requesting(() => new Promise<Response>(() => {}));
    const reading = read(deps, TREE, 'pk', {});

    timers[0]!.run();
    expect(await reading).toEqual({ failed: { status: 0, body: { error: 'The server did not answer: TimeoutError: That took too long.' } } });
  });
});
