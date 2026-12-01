import { describe, expect, it, vi } from 'vitest';
import { SETTINGS_CHECK, SETTINGS_READ, SETTINGS_SAVE } from '@switchboard/core/settingsRoutes';
import { call } from '../src/call.js';
import type { Post, Posted } from '../src/call.js';
import { FAILURE_TEXT } from '../src/request.js';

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
    const { post, sent } = posting({ status: 200, body: { errors: ['sessions.concurrency: too high', 3], warnings: ['voice is retired'] } });

    // An older hub sends no issues.
    expect(await call(post, SETTINGS_CHECK, { settings: { sessions: {} } })).toEqual({ value: { errors: ['sessions.concurrency: too high', '3'], warnings: ['voice is retired'], issues: [] } });
    expect(sent).toEqual([{ name: 'page-settings-check', body: { settings: { sessions: {} } }, timeout: SETTINGS_CHECK.timeoutMs }]);
    expect(SETTINGS_CHECK.timeoutMs).toBeGreaterThan(0);
  });

  it("keeps the check's issues that give a path and a message, and drops the rest", async () => {
    const issue = { path: 'sources.acme.repo', message: 'sources.acme.repo must be set.' };
    const answer = { status: 200, body: { errors: [issue.message], warnings: [], issues: [issue, { path: 3, message: 'x' }, { path: 'sources.acme' }, null] } };

    expect(await call(posting(answer).post, SETTINGS_CHECK, { settings: {} })).toEqual({ value: { errors: [issue.message], warnings: [], issues: [issue] } });
  });

  it("passes a refusal through with the hub's reasons", async () => {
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
