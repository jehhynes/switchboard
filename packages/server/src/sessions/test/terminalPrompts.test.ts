import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { sessionViewOf } from '@switchboard/domain/providers/provider';
import { PERMISSION_PROMPT, START_PROMPT, heldRecord } from '@switchboard/claude';
import { HolderClient } from '@switchboard/holder';
import { Host } from '@switchboard/holder/host';
import { Activity } from '../../activity.js';
import { NOT_SHOWN, NOTHING_OPEN, PageScopes } from '../../access/pageScopes.js';
import { FakeHeld, pageEventsOf, select as selectOn, stored, useTempDir, dir, world } from '../../conversation/test/conversationFixtures.js';
import { promptKeyVia, promptVia, scopedBy } from '../../conversation/test/sessionRouteCalls.js';
import { claudeService } from '../../test/claudeService.js';
import { migrated } from '../../test/migrated.js';
import { BUILT_IN_PROVIDERS } from '../../test/providers.js';
import { NOW, session } from '../../test/viewFixtures.js';
import type { Session as StoredSession } from '@switchboard/domain/model';
import { PagePrompts } from '../terminalPrompts.js';

useTempDir();

/** World's work items with a page, a conversation service over Claude's adapter, and the page's terminal prompts read through it, as the server wires them. */
function setup() {
  const store = migrated.open();
  const view = world();
  let keys = 0;
  const scopes = new PageScopes({ store: { workItem: (id) => store.work.workItem(id), ticket: (id) => store.work.ticket(id), sessionsFor: (workItemId) => store.sessions.sessionsFor(workItemId) }, newKey: () => `k${++keys}` });
  const held = new FakeHeld();
  const pageEvents = pageEventsOf(scopes);
  const providerView = (session: Parameters<typeof sessionViewOf>[1]) => sessionViewOf(BUILT_IN_PROVIDERS, session);
  const service = claudeService({ providerView, activity: new Activity(), store, pageScopes: scopes, pageEvents, projectsDir: join(dir, 'projects'), claudeConfig: join(dir, '.claude.json'), screen: async (session) => held.screen(session), input: held, tracked: () => true, now: () => NOW, newId: () => 'id', log: () => {} });
  const prompts = scopedBy(new PagePrompts({ session: (id) => store.sessions.session(id), providerView, prompts: (session) => service.prompts(session), input: held, now: () => NOW, sleep: async () => {}, log: () => {} }), scopes);

  stored(store, view);
  scopes.update(view.view);

  const openPage = () => {
    const key = scopes.openPage();

    pageEvents.open(key, () => {});
    return { key };
  };
  const select = (on: PageScopes, key: string, input: { workItemId: number; sessionId?: string | null }) => selectOn(on, service, key, input);

  return { store, view, scopes, pageEvents, prompts, held, openPage, select };
}

describe('PagePrompts', () => {
  it("shows the page its session's permission prompt from the screen and presses only that prompt's keys, under the input reservation", async () => {
    const { pageEvents, store, prompts, openPage, held, scopes, select } = setup();
    const page = openPage();
    const prompt = readFileSync(join(import.meta.dirname, '..', '..', '..', '..', 'claude', 'src', 'terminal', 'test', 'fixtures', 'prompts', 'permission.txt'), 'utf8').split('\n');
    const ask = (body: Record<string, unknown> = {}) => promptVia(prompts, { pageKey: page.key, scopeGen: 1, opId: 'p', sessionId: 's3', ...body });
    const press = (key: string, opId: string, id: string) => promptKeyVia(prompts, { pageKey: page.key, scopeGen: 1, opId, sessionId: 's3', launch: null, prompt: id, key });

    const interactions = () => (pageEvents.hello(page.key) as { sessions: Array<{ interactions: readonly unknown[] }> }).sessions[0]!.interactions;

    select(scopes, page.key, { workItemId: 3 });
    held.shown = prompt;
    expect((await ask()).body).toEqual({ error: 'The session is not waiting on a prompt.' });
    expect(interactions()).toEqual([]);
    store.sessions.updateSession('s3', { state: 'waiting', stateDetail: PERMISSION_PROMPT });
    // The page reads the screen because its session says it waits on a prompt there, under the title its provider gives.
    expect(interactions()).toEqual([expect.objectContaining({ shape: 'terminal-prompt', title: 'Claude asks for permission' })]);

    const shown = ((await ask()).body as { prompt: { id: string; options: Array<{ key: string }> } }).prompt;

    expect(shown.options.map((option) => option.key)).toEqual(['1', '2', '3', '4']);
    expect((await ask({ sessionId: 's2' })).status).toBe(403);
    expect((await ask({ scopeGen: 0 })).status).toBe(409);

    // A key for a prompt the screen no longer shows, a choice it lacks, or right after a terminal key is never written.
    expect((await press('1', 'k1', 'stale')).body).toEqual({ error: 'The terminal shows something else now. Answer there, or try again here.' });
    expect((await press('7', 'k2', shown.id)).body).toEqual({ error: 'The prompt has no such choice.' });
    expect((await press('next', 'k3', shown.id)).status).toBe(409);
    held.keyAt = NOW - 500;
    expect((await press('1', 'k4', shown.id)).body).toEqual({ error: 'A key was just typed in the terminal. Try again in a moment.' });
    expect((await press('Enter', 'k5', shown.id)).status).toBe(400);
    expect(held.writes).toEqual([]);

    held.keyAt = null;
    // A retry while the first is still pressing gets its answer and presses nothing more.
    expect(await Promise.all([press('1', 'k6', shown.id), press('1', 'k6', shown.id)])).toEqual([{ status: 200, body: { done: true } }, { status: 200, body: { done: true } }]);
    expect(await press('escape', 'k7', shown.id)).toEqual({ status: 200, body: { done: true } });
    expect(held.writes).toEqual(['1', '\u001b']);
    expect(held.reservations.length).toBe(held.released);
    expect(held.reservations.at(-1)).toEqual({ sessionId: 's3', launch: null });

    held.refuse = 'The session is ending.';
    expect((await press('1', 'k8', shown.id)).body).toEqual({ error: 'The session is ending.' });
    expect(held.writes).toHaveLength(2);
  });

  it('refuses to show or press a prompt when the session has no terminal prompt adapter, and sends the page none to read', async () => {
    const { pageEvents, store, prompts, openPage, scopes, select } = setup();
    const page = openPage();

    store.sessions.updateSession('s1', { state: 'waiting', stateDetail: PERMISSION_PROMPT });
    expect(select(scopes, page.key, { workItemId: 1 }).status).toBe(200);
    expect((pageEvents.hello(page.key) as { sessions: Array<{ interactions: readonly unknown[] }> }).sessions[0]!.interactions).toEqual([]);
    const input = { pageKey: page.key, scopeGen: scopes.scope(page.key)!.scopeGen, sessionId: 's1' };
    const refused = { status: 409, body: { error: "This session's prompts are not shown on the page." } };

    expect(await promptVia(prompts, { ...input, opId: 'read' })).toEqual(refused);
    expect(await promptKeyVia(prompts, { ...input, opId: 'press', launch: null, prompt: 'shown', key: '1' })).toEqual(refused);
  });

  it('presses a prompt key through the holder only while its screen is the one checked, so output after the check refuses it', async () => {
    const { store, prompts, openPage, held, scopes, select } = setup();
    const page = openPage();
    const prompt = readFileSync(join(import.meta.dirname, '..', '..', '..', '..', 'claude', 'src', 'terminal', 'test', 'fixtures', 'prompts', 'permission.txt'), 'utf8').split('\n');
    const typed: string[] = [];
    let emit: (data: string) => void = () => undefined;
    const host = new Host({
      token: 'a'.repeat(64),
      build: 'build-1',
      spawnPty: () => ({
        pid: 1000,
        onData: (listener) => ((emit = listener), { dispose: () => undefined }),
        onExit: () => ({ dispose: () => undefined }),
        write: (data) => void typed.push(data),
        resize: () => undefined,
      }),
      killTree: async () => null,
    });
    const client = await HolderClient.connect({ port: await host.listen(), token: 'a'.repeat(64) });
    const press = (opId: string, id: string) => promptKeyVia(prompts, { pageKey: page.key, scopeGen: 1, opId, sessionId: 's3', launch: null, prompt: id, key: '1' });
    let afterRead: () => void = () => undefined;

    try {
      await client.spawn({ session: 's3', label: 's3', file: 'claude', args: [], cwd: 'D:/work', env: {}, cols: 110, rows: prompt.length });
      emit(prompt.join('\r\n'));
      held.screen = async (session) => {
        const read = await client.snapshot(session, 0);

        afterRead();
        return read;
      };
      held.write = (session, data, ifRev?: number) => client.write(session, data, false, ifRev);
      select(scopes, page.key, { workItemId: 3 });
      store.sessions.updateSession('s3', { state: 'waiting', stateDetail: PERMISSION_PROMPT });

      const shown = ((await promptVia(prompts, { pageKey: page.key, scopeGen: 1, opId: 'p', sessionId: 's3' })).body as { prompt: { id: string } }).prompt;

      // The program redraws after the server read the screen and before it types: the key is not written.
      afterRead = () => emit('\u001b[2K');
      expect((await press('k1', shown.id)).body).toEqual({ error: 'The key was not sent: The terminal changed since its screen was read.' });
      expect(typed).toEqual([]);

      afterRead = () => undefined;
      expect(await press('k2', shown.id)).toEqual({ status: 200, body: { done: true } });
      expect(typed).toEqual(['1']);
    } finally {
      client.close();
      await host.close();
    }
  });

  it("shows the page a start prompt, such as folder trust, and answers an unnumbered option with the arrows and Enter (R41)", async () => {
    const { store, prompts, openPage, held, scopes, select } = setup();
    const page = openPage();
    const trust = readFileSync(join(import.meta.dirname, '..', '..', '..', '..', 'claude', 'src', 'terminal', 'test', 'fixtures', 'prompts', 'trust.txt'), 'utf8').split('\n');
    const ask = () => promptVia(prompts, { pageKey: page.key, scopeGen: 1, opId: 'p', sessionId: 's3' });
    const press = (key: string, opId: string, id: string) => promptKeyVia(prompts, { pageKey: page.key, scopeGen: 1, opId, sessionId: 's3', launch: null, prompt: id, key });

    select(scopes, page.key, { workItemId: 3 });
    held.shown = trust;
    store.sessions.updateSession('s3', { state: 'waiting', stateDetail: START_PROMPT });

    const shown = ((await ask()).body as { prompt: { id: string; options: Array<{ key: string; label: string }> } }).prompt;

    expect(shown.options.map((option) => [option.key, option.label])).toEqual([['1', 'No, exit'], ['2', 'Yes, I trust this folder']]);
    expect((await press('3', 'k1', shown.id)).body).toEqual({ error: 'The prompt has no such choice.' });
    expect(held.writes).toEqual([]);

    // Enter follows only once the screen shows the cursor on the option.
    const moved = trust.map((line) => line.replace(' ❯ No, exit', '   No, exit').replace('   Yes, I trust', ' ❯ Yes, I trust'));
    const write = held.write.bind(held);
    let onArrow: () => void = () => (held.shown = moved);
    const checked: Array<number | undefined> = [];

    held.write = async (one, data, ifRev?: number) => {
      checked.push(ifRev);
      if (data === '\u001b[B') onArrow();
      return write(one, data);
    };
    expect(await press('2', 'k2', shown.id)).toEqual({ status: 200, body: { done: true } });
    expect(held.writes).toEqual(['\u001b[B', '\r']);
    // The arrow goes to the screen the press checked, and Enter to the one that showed the cursor on the option.
    expect(checked).toEqual([0, 1]);

    // Another prompt, or a key typed in a terminal, after the arrows gets no Enter.
    held.shown = trust;
    onArrow = () => (held.shown = ['─'.repeat(20), ' New MCP server found in this project: acme', ' ❯ Use this server', '   Continue without it', ' Enter to confirm · Esc to cancel']);
    expect((await press('2', 'k3', shown.id)).body).toEqual({ error: 'The terminal shows something else now. Answer there, or try again here.' });
    held.shown = trust;
    onArrow = () => {
      held.shown = moved;
      held.keyAt = NOW;
    };
    expect((await press('2', 'k4', shown.id)).body).toEqual({ error: 'A key was typed in the terminal while the page answered. Answer there, or try again here.' });
    expect(held.writes).toEqual(['\u001b[B', '\r', '\u001b[B', '\u001b[B']);
    expect(held.reservations.length).toBe(held.released);

    // With more than one arrow, each goes only to the prompt checked again before it: a prompt that changed after the first gets no second.
    const three = trust.flatMap((line) => (line.startsWith('   Yes, I trust') ? [line, '   Ask me again later'] : [line]));
    const other = ['─'.repeat(20), ' New MCP server found in this project: acme', ' ❯ Use this server', '   Continue without it', '   Decide later', ' Enter to confirm · Esc to cancel'];

    held.keyAt = null;
    held.shown = three;

    const third = ((await ask()).body as { prompt: { id: string; options: Array<{ key: string }> } }).prompt;

    expect(third.options.map((option) => option.key)).toEqual(['1', '2', '3']);
    held.writes.length = 0;
    checked.length = 0;
    onArrow = () => (held.shown = other);
    expect((await press('3', 'k5', third.id)).body).toEqual({ error: 'The terminal shows something else now. Answer there, or try again here.' });
    expect(held.writes).toEqual(['\u001b[B']);
    expect(checked).toEqual([held.rev - 1]);
  });
});

describe('a prompt key whose page moves while it waits for the session’s lane', () => {
  const permission = readFileSync(join(import.meta.dirname, '..', '..', '..', '..', 'claude', 'src', 'terminal', 'test', 'fixtures', 'prompts', 'permission.txt'), 'utf8').split('\n');

  /** A page on work item 3's session s3 at a permission prompt, whose press waits for the lane until `release`. */
  async function waiting() {
    const t = setup();
    const page = t.openPage();
    const reserve = t.held.reserve.bind(t.held);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((done) => (release = done));

    t.select(t.scopes, page.key, { workItemId: 3 });
    t.held.shown = permission;
    t.store.sessions.updateSession('s3', { state: 'waiting', stateDetail: PERMISSION_PROMPT });

    const shown = ((await promptVia(t.prompts, { pageKey: page.key, scopeGen: 1, opId: 'p', sessionId: 's3' })).body as { prompt: { id: string } }).prompt;

    t.held.reserve = async (...args) => {
      await gate;
      return reserve(...args);
    };

    const pressed = promptKeyVia(t.prompts, { pageKey: page.key, scopeGen: 1, opId: 'k', sessionId: 's3', launch: null, prompt: shown.id, key: '1' });

    await new Promise((done) => setTimeout(done, 0));
    return { ...t, page, release, pressed };
  }

  const moves: Array<[string, (t: Awaited<ReturnType<typeof waiting>>) => void, { error: string; code: string }]> = [
    ['another session selected', ({ select, scopes, page }) => void select(scopes, page.key, { workItemId: 2 }), { error: NOT_SHOWN, code: 'out-of-scope' }],
    [
      'the session ended and a new one is current',
      ({ store, scopes, view }) => {
        store.sessions.updateSession('s3', { state: 'ended' });
        store.sessions.insertSession(session({ id: 's3b', workItemId: 3, cwd: 'D:/w3', providerRecord: heldRecord(true), startedAt: NOW + 1 }) as StoredSession);
        scopes.update(view.view);
      },
      { error: NOT_SHOWN, code: 'out-of-scope' },
    ],
    [
      'the work item deleted',
      ({ store, scopes, view }) => {
        store.work.deleteWorkItem(3);
        scopes.update(view.view);
      },
      { error: NOTHING_OPEN, code: 'out-of-scope' },
    ],
  ];

  it.each(moves)('presses nothing once %s, refused as the page’s scope', async (_name, move, refusal) => {
    const t = await waiting();

    move(t);
    t.release();
    expect(await t.pressed).toEqual({ status: 403, body: refusal });
    expect(t.held.writes).toEqual([]);
    expect(t.held.released).toBe(t.held.reservations.length);
  });

  it('presses nothing when the page moves while the screen is read', async () => {
    const t = setup();
    const page = t.openPage();
    const screen = t.held.screen.bind(t.held);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((done) => (release = done));

    t.select(t.scopes, page.key, { workItemId: 3 });
    t.held.shown = permission;
    t.store.sessions.updateSession('s3', { state: 'waiting', stateDetail: PERMISSION_PROMPT });

    const shown = ((await promptVia(t.prompts, { pageKey: page.key, scopeGen: 1, opId: 'p', sessionId: 's3' })).body as { prompt: { id: string } }).prompt;

    t.held.screen = async (session) => {
      await gate;
      return screen(session);
    };

    const pressed = promptKeyVia(t.prompts, { pageKey: page.key, scopeGen: 1, opId: 'k', sessionId: 's3', launch: null, prompt: shown.id, key: '1' });

    await new Promise((done) => setTimeout(done, 0));
    t.select(t.scopes, page.key, { workItemId: 2 });
    release();
    expect(await pressed).toEqual({ status: 403, body: { error: NOT_SHOWN, code: 'out-of-scope' } });
    expect(t.held.writes).toEqual([]);
  });

  it('refuses as the page’s scope a press whose screen read failed while the page moved', async () => {
    const t = setup();
    const page = t.openPage();
    let release: () => void = () => undefined;
    const gate = new Promise<void>((done) => (release = done));

    t.select(t.scopes, page.key, { workItemId: 3 });
    t.held.shown = permission;
    t.store.sessions.updateSession('s3', { state: 'waiting', stateDetail: PERMISSION_PROMPT });

    const shown = ((await promptVia(t.prompts, { pageKey: page.key, scopeGen: 1, opId: 'p', sessionId: 's3' })).body as { prompt: { id: string } }).prompt;

    t.held.screen = async () => {
      await gate;
      throw new Error('The terminal holder closed the connection.');
    };

    const pressed = promptKeyVia(t.prompts, { pageKey: page.key, scopeGen: 1, opId: 'k', sessionId: 's3', launch: null, prompt: shown.id, key: '1' });

    await new Promise((done) => setTimeout(done, 0));
    t.select(t.scopes, page.key, { workItemId: 2 });
    release();
    expect(await pressed).toEqual({ status: 403, body: { error: NOT_SHOWN, code: 'out-of-scope' } });
    expect(t.held.writes).toEqual([]);
  });

  it('presses the key when the page still shows the session', async () => {
    const t = await waiting();

    t.release();
    expect(await t.pressed).toEqual({ status: 200, body: { done: true } });
    expect(t.held.writes).toEqual(['1']);
  });
});
