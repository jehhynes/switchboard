import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FOLDERS, NEW_SESSION, PAGE_SESSION, SCHEDULE_RUN } from '@volant/shared/routes/newSessionRoutes';
import { PAGE_GONE, PageScopes } from '../../access/pageScopes.js';
import { stored, world } from '../../conversation/test/conversationFixtures.js';
import { providerChoiceError, newSessionRoutes } from '../newSession.js';
import type { NewSessionDeps } from '../newSession.js';
import type { RouteContext } from '../../routes/routeHandler.js';
import { OPERATION_REUSED, operationKey, record } from '../../routes/operations.js';
import { declared } from '../../routes/test/declared.js';
import { PROVIDERS } from '../../test/helpers.js';
import { migrated } from '../../test/migrated.js';

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'server-new-session-'));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** The New session form's routes, built from their declared inputs alone, with what each was asked to do; `extra` replaces deps. */
function setup(extra: Partial<NewSessionDeps> = {}) {
  const events: Array<Record<string, unknown>> = [];
  const created: Array<Record<string, unknown>> = [];
  const remembered: string[] = [];
  const shown: Array<[string, number]> = [];
  const roots = { recent: [] as string[], repos: [] as Array<{ name: string; folder: string }>, worktrees: [] as string[] };
  let changed = 0;
  const store = migrated.open();
  const routes = newSessionRoutes({
    providers: () => PROVIDERS,
    folderRoots: () => roots,
    rememberFolder: (folder) => remembered.push(folder),
    operations: store.operations,
    // Page keys k1 and k2 are one sign-in's, as a page reconnected under a new key is; no open page holds `gone`.
    actor: (key) => (key === 'gone' ? null : key === 'k3' ? 'sign-in-b' : 'sign-in-a'),
    now: () => 1_000,
    newStandalone: (folder, provider, model, prompt, made) => {
      created.push({ kind: 'session', folder, provider, model, prompt });

      if (prompt === 'refuse') {
        return { refused: 'Code Mode sessions need hooks.' };
      }

      made(50 + created.length);
      return { workItemId: 50 + created.length };
    },
    newTask: (folder, provider, model, prompt, start, made) => {
      created.push({ kind: 'task', folder, provider, model, prompt, start });
      made(50 + created.length);
      return { workItemId: 50 + created.length };
    },
    schedules: () => ['nightly', 'refused'],
    runSchedule: (name) => {
      events.push({ type: 'run-schedule', name });
      return name === 'refused' ? { refused: 'nightly already has an open work item.' } : { workItemId: 70 + events.length };
    },
    newItemSession: async () => ({ refused: 'No work item session here.' }),
    show: (key, workItemId) => shown.push([key, workItemId]),
    shown: () => null,
    workItemChanged: () => void changed++,
    ...extra,
  });
  const page = 'k1';
  /** Answers `path` as the router does once the caller passed its checks: the page `key`, from this computer unless `remote`. */
  const answer = (path: string, body: Record<string, unknown>, context: Partial<RouteContext> = {}) => {
    const handler = routes.find((one) => one.route.path === path)!;

    return handler.answer({ pageKey: page, ...body }, { key: page, remote: false, ...context }).then((reply) => declared(handler.route, reply));
  };

  return { answer, page, events, created, remembered, shown, roots, store, changed: () => changed };
}

describe("the New session form's routes", () => {
  it("runs More Actions' Run a schedule now, in schedules the header offers only, and opens the run on the page", async () => {
    const { answer, events, shown, page } = setup();

    expect(await answer(SCHEDULE_RUN.path, { opId: 'a7', schedule: 'nightly' })).toEqual({ status: 200, body: { done: true, workItemId: 71 } });
    expect(events.at(-1)).toEqual({ type: 'run-schedule', name: 'nightly' });
    expect(shown).toEqual([[page, 71]]);
    // A retry runs nothing more.
    expect(await answer(SCHEDULE_RUN.path, { opId: 'a7', schedule: 'nightly' })).toEqual({ status: 200, body: { done: true, workItemId: 71 } });
    // The same opId from another page key is that page's own.
    expect(await answer(SCHEDULE_RUN.path, { opId: 'a7', schedule: 'nightly' }, { key: 'k2' })).toEqual({ status: 200, body: { done: true, workItemId: 72 } });
    expect(await answer(SCHEDULE_RUN.path, { opId: 'a8', schedule: 'weekly' })).toEqual({ status: 400, body: { error: 'No schedule is named weekly.' } });
    // The flow's refusal is passed on and not kept, so a retry runs again.
    expect(await answer(SCHEDULE_RUN.path, { opId: 'a9', schedule: 'refused' })).toEqual({ status: 409, body: { error: 'nightly already has an open work item.' } });
    expect(await answer(SCHEDULE_RUN.path, { opId: 'a9', schedule: 'refused' })).toEqual({ status: 409, body: { error: 'nightly already has an open work item.' } });
    // A prompt is the New session form's, no longer page-adhoc's.
    expect(await answer(SCHEDULE_RUN.path, { opId: 'a10', prompt: 'Look around', repoRoot: 'D:/w1', start: true, provider: 'codex' })).toEqual({ status: 400, body: { error: 'Expected {pageKey, opId, schedule}.', code: 'invalid-input' } });
    expect(events).toHaveLength(4);
    expect(shown).toEqual([[page, 71], ['k2', 72]]);
  });

  it("makes the New session form's session or task in a folder the server checks, once per opId, and remembers the folder", async () => {
    const { answer, created, remembered, shown, page, changed } = setup();
    const folder = join(dir, 'work');

    mkdirSync(folder, { recursive: true });

    // Empty: a session now; the page shows it.
    expect(await answer(NEW_SESSION.path, { opId: 's1', folder, provider: 'codex', model: ' gpt-6.2-sol ' })).toEqual({ status: 200, body: { workItemId: 51, folder: realpathSync.native(folder), run: 'now' } });
    expect(created.at(-1)).toEqual({ kind: 'session', folder: realpathSync.native(folder), provider: 'codex', model: 'gpt-6.2-sol', prompt: null });
    expect(remembered).toEqual([realpathSync.native(folder)]);
    expect(shown).toEqual([[page, 51]]);
    expect(changed()).toBe(1);
    // A repeat, from the page reconnected under a new key too, answers the first; with other details it is refused; another sign-in's is its own.
    expect(await answer(NEW_SESSION.path, { opId: 's1', folder, provider: 'codex', model: ' gpt-6.2-sol ' }, { key: 'k2' })).toEqual({ status: 200, body: { workItemId: 51, folder: realpathSync.native(folder), run: 'now' } });
    expect(await answer(NEW_SESSION.path, { opId: 's1', folder, provider: 'claude' })).toEqual({ status: 409, body: { error: 'This form was already sent with other details. Open it again to send these.' } });
    expect(created).toHaveLength(1);
    expect(await answer(NEW_SESSION.path, { opId: 's1', folder, provider: 'claude' }, { key: 'k3' })).toMatchObject({ status: 200, body: { workItemId: 52 } });
    // A page key with no sign-in is refused, not kept under the key.
    expect(await answer(NEW_SESSION.path, { opId: 's9', folder, provider: 'claude' }, { key: 'gone' })).toEqual({ status: 403, body: { error: PAGE_GONE, code: 'page-closed' } });
    expect(created).toHaveLength(2);
    // A first message as the conversation's first turn, or a task queued or waiting.
    expect(await answer(NEW_SESSION.path, { opId: 's2', folder, provider: 'claude', prompt: '  Find the bug  ', run: 'now' })).toMatchObject({ status: 200, body: { run: 'now' } });
    expect(created.at(-1)).toMatchObject({ kind: 'session', prompt: 'Find the bug' });
    expect(await answer(NEW_SESSION.path, { opId: 's3', folder, provider: 'claude', prompt: 'Sweep', run: 'queue' })).toMatchObject({ status: 200, body: { run: 'queue' } });
    expect(created.at(-1)).toMatchObject({ kind: 'task', prompt: 'Sweep', start: true, model: null });
    expect(await answer(NEW_SESSION.path, { opId: 's4', folder, provider: 'claude', prompt: 'Later', run: 'wait', model: 'opus' })).toMatchObject({ status: 200, body: { run: 'wait' } });
    expect(created.at(-1)).toMatchObject({ kind: 'task', prompt: 'Later', start: false, model: 'opus' });
    // A task needs a message; bad fields, a provider that is not registered, a missing or relative folder and the flow's refusal create nothing.
    expect(await answer(NEW_SESSION.path, { opId: 's5', folder, provider: 'claude', prompt: ' ', run: 'wait' })).toEqual({ status: 400, body: { error: 'A task needs a first message.' } });
    for (const bad of [{ run: 'later' }, { model: ' ' }, { model: 'm'.repeat(201) }, { prompt: 7 }, { prompt: 'x'.repeat(10_001) }, { opId: '' }, { opId: 'o'.repeat(201) }, { folder: 7 }]) {
      expect(await answer(NEW_SESSION.path, { opId: 's6', folder, provider: 'claude', ...bad })).toEqual({ status: 400, body: { error: 'Expected {opId, folder, provider, model?, prompt?, run?}.', code: 'invalid-input' } });
    }
    expect(await answer(NEW_SESSION.path, { opId: 's6', folder, provider: 'gpt' })).toEqual({ status: 400, body: { error: 'Choose Claude or Codex.' } });
    // A folder deleted after the form listed it, and a file, are each refused in the words a start and a resume use.
    const gone = join(dir, 'gone');
    const file = join(dir, 'notes.txt');

    mkdirSync(gone);
    rmSync(gone, { recursive: true });
    writeFileSync(file, 'notes');
    expect(await answer(NEW_SESSION.path, { opId: 's8', folder: gone, provider: 'claude' })).toEqual({ status: 400, body: { error: `The folder ${gone} does not exist.` } });
    expect(await answer(NEW_SESSION.path, { opId: 's8', folder: file, provider: 'claude' })).toEqual({ status: 400, body: { error: `${file} is not a folder.` } });
    expect((await answer(NEW_SESSION.path, { opId: 's9', folder: 'work', provider: 'claude' })).status).toBe(400);
    expect(await answer(NEW_SESSION.path, { opId: 's10', folder, provider: 'claude', prompt: 'refuse' })).toEqual({ status: 409, body: { error: 'Code Mode sessions need hooks.' } });
    expect(created).toHaveLength(6);
    expect(shown).toHaveLength(5);
    expect([providerChoiceError([]), providerChoiceError(['Claude']), providerChoiceError(['Ada', 'Ben', 'Claude'])]).toEqual(['No provider is registered.', 'Choose Claude.', 'Choose Ada, Ben or Claude.']);
  });

  it('keeps a paired device to folders in the recent folders, repo roots and worktrees, and lists folders without dot folders, build output or links out', async () => {
    const { answer, created, roots } = setup();
    const root = join(dir, 'repo');
    const outside = join(dir, 'outside');

    for (const one of [join(root, 'src'), join(root, 'Docs'), join(root, '.git'), join(root, 'node_modules'), join(root, 'inner'), outside]) {
      mkdirSync(one, { recursive: true });
    }

    writeFileSync(join(root, 'README.md'), '');
    symlinkSync(outside, join(root, 'away'), 'junction');
    symlinkSync(join(root, 'inner'), join(root, 'near'), 'junction');
    roots.repos = [
      { name: 'root', folder: root },
      { name: 'missing', folder: join(dir, 'missing') },
    ];

    // This computer's page may use any folder; a paired device's only those under the roots, and no link out of them, whatever the body says.
    const remote = { remote: true };

    expect((await answer(NEW_SESSION.path, { opId: 'r1', folder: outside, provider: 'claude', remote: true })).status).toBe(200);
    expect(await answer(NEW_SESSION.path, { opId: 'r2', folder: outside, provider: 'claude', remote: false }, remote)).toMatchObject({ status: 400, body: { error: expect.stringContaining('is not in a recent folder, a listed repository or a worktree') } });
    expect((await answer(NEW_SESSION.path, { opId: 'r3', folder: join(root, 'away'), provider: 'claude' }, remote)).status).toBe(400);
    expect((await answer(NEW_SESSION.path, { opId: 'r4', folder: join(root, 'src'), provider: 'claude' }, remote)).status).toBe(200);
    // A paired device gets one text for a missing folder and a file, so it cannot learn which exists.
    for (const [opId, path] of [['r5', join(dir, 'missing')], ['r6', join(root, 'README.md')]] as const) {
      expect(await answer(NEW_SESSION.path, { opId, folder: path, provider: 'claude' }, remote)).toEqual({ status: 400, body: { error: `${path} is not a folder a session can run in.` } });
    }
    expect(created).toHaveLength(2);

    // The starting places: folders that exist, and the home folder and drives on this computer's page only.
    const local = (await answer(FOLDERS.path, {})).body as { repos: Array<{ name: string; folder: string }>; computer: string[] };
    expect(local.repos).toEqual([{ name: 'root', folder: root }]);
    expect(local.computer[0]).toBe(homedir());
    expect(((await answer(FOLDERS.path, { path: null }, remote)).body as { computer: string[] }).computer).toEqual([]);
    expect(((await answer(FOLDERS.path, { path: ' ' })).body as { computer: string[] }).computer[0]).toBe(homedir());

    // A listing: subfolders by name, links in only where they stay inside on a paired device, and no parent above a root there.
    const listed = (await answer(FOLDERS.path, { path: root })).body as { path: string; parent: string | null; folders: { name: string }[] };
    expect(listed.folders.map((one) => one.name)).toEqual(['away', 'Docs', 'inner', 'near', 'src']);
    expect(listed.parent).toBe(realpathSync.native(dir));
    const paired = (await answer(FOLDERS.path, { path: root }, remote)).body as { parent: string | null; folders: { name: string }[] };
    expect(paired.folders.map((one) => one.name)).toEqual(['Docs', 'inner', 'near', 'src']);
    expect(paired.parent).toBeNull();
    expect(((await answer(FOLDERS.path, { path: join(root, 'src') }, remote)).body as { parent: string }).parent).toBe(realpathSync.native(root));
    expect(await answer(FOLDERS.path, { path: outside }, remote)).toMatchObject({ status: 400 });
    expect(await answer(FOLDERS.path, { path: join(root, 'README.md') })).toMatchObject({ status: 400, body: { error: expect.stringContaining('is not a folder') } });
    expect(await answer(FOLDERS.path, { path: 7 })).toEqual({ status: 400, body: { error: 'Expected {pageKey, path?}.', code: 'invalid-input' } });
  });

  it("starts New session in this work item…'s session in the work item the page shows, with the draft's first message, once per opId", async () => {
    const made: Array<[number, string, string | undefined, string | null]> = [];
    let refuse: string | null = null;
    let signIn: string | null = 'sign-in';
    let keys = 0;
    let scopes: PageScopes | null = null;
    const { answer, store, changed } = setup({
      newItemSession: async (workItemId, prompt, provider, model, recorded) => {
        if (refuse !== null) return { refused: refuse };
        made.push([workItemId, prompt, provider, model]);
        recorded(`new-${made.length}`);
        return { sessionId: `new-${made.length}` };
      },
      // Every page is one sign-in's, as a page reconnected under a new key is.
      actor: () => signIn,
      show: (key, workItemId) => void scopes!.select(key, workItemId),
    });
    const view = world();

    scopes = new PageScopes({ store: { workItem: (id) => store.work.workItem(id), ticket: (id) => store.work.ticket(id), sessionsFor: (workItemId) => store.sessions.sessionsFor(workItemId) }, newKey: () => `pk${++keys}` });
    stored(store, view);
    scopes.update(view.view);

    const page = scopes.openPage();
    const ask = (body: Record<string, unknown>) => answer(PAGE_SESSION.path, body, { key: String(body['pageKey']), scopes: scopes! });

    expect((await ask({ pageKey: page, scopeGen: 0, opId: 'n', text: 'Hi' })).status).toBe(403);
    scopes.select(page, 3);
    expect((await ask({ pageKey: page, scopeGen: 0, opId: 'n', text: 'Hi' })).status).toBe(409);
    expect((await ask({ pageKey: page, scopeGen: 1, opId: 'n', text: 'Hi', provider: 'gpt' })).status).toBe(400);
    expect((await ask({ pageKey: page, scopeGen: 1, opId: 'n' })).status).toBe(400);
    expect(await ask({ pageKey: page, scopeGen: 1, opId: 'n', text: '  ' })).toEqual({ status: 400, body: { error: 'Write the first message of the new conversation.' } });
    expect(made).toEqual([]);

    // The work item is the page's, never one it names; the flow's refusal comes back as it is.
    refuse = 'A session of this work item is in a turn.';
    expect(await ask({ pageKey: page, scopeGen: 1, opId: 'r', text: 'Hi', workItemId: 2 })).toEqual({ status: 409, body: { error: refuse } });
    refuse = null;
    expect(await ask({ pageKey: page, scopeGen: 1, opId: 'n', text: 'Why did it fail?', provider: 'codex', workItemId: 2 })).toEqual({ status: 200, body: { workItemId: 3, sessionId: 'new-1' } });
    expect(made).toEqual([[3, 'Why did it fail?', 'codex', null]]);
    // The page shows the new session, its work item's current one, with a new scope generation, and each page gets its entry again.
    expect(scopes.scope(page)).toMatchObject({ workItemId: 3, scopeGen: 2 });
    expect(scopes.scope(page)!.earlier).not.toBe(true);
    expect(changed()).toBe(1);

    // A retry of the same send starts nothing more, even after the scope moved on.
    expect(await ask({ pageKey: page, scopeGen: 1, opId: 'n', text: 'Why did it fail?', provider: 'codex' })).toEqual({ status: 200, body: { workItemId: 3, sessionId: 'new-1' } });
    // A provider it does not know is refused before the repeat is looked up.
    expect((await ask({ pageKey: page, scopeGen: 1, opId: 'n', text: 'Why did it fail?', provider: 'gpt' })).status).toBe(400);
    expect(made).toHaveLength(1);

    // So does one from the page reconnected under a new key and scope generation, while it shows the same work item.
    const again = scopes.openPage();

    scopes.select(again, 3);
    expect(await ask({ pageKey: again, scopeGen: scopes.scope(again)!.scopeGen, opId: 'n', text: 'Why did it fail?', provider: 'codex' })).toEqual({ status: 200, body: { workItemId: 3, sessionId: 'new-1' } });
    expect(made).toHaveLength(1);
    // The same opId with another message or provider, or from a page showing another work item, is refused.
    const reused = { status: 409, body: { error: 'This form was already sent with other details. Open it again to send these.' } };
    expect(await ask({ pageKey: again, scopeGen: scopes.scope(again)!.scopeGen, opId: 'n', text: 'Why did it pass?', provider: 'codex' })).toEqual(reused);
    expect(await ask({ pageKey: again, scopeGen: scopes.scope(again)!.scopeGen, opId: 'n', text: 'Why did it fail?' })).toEqual(reused);
    scopes.select(again, 2);
    expect(await ask({ pageKey: again, scopeGen: scopes.scope(again)!.scopeGen, opId: 'n', text: 'Why did it fail?', provider: 'codex' })).toEqual(reused);
    // A page with no selection is refused as before, not answered.
    expect((await ask({ pageKey: scopes.openPage(), scopeGen: 0, opId: 'n', text: 'Why did it fail?', provider: 'codex' })).status).toBe(403);
    // A page key with no sign-in is refused, not kept under the key.
    const unsigned = scopes.openPage();

    scopes.select(unsigned, 3);
    signIn = null;
    expect(await ask({ pageKey: unsigned, scopeGen: scopes.scope(unsigned)!.scopeGen, opId: 'u', text: 'Why did it fail?', provider: 'codex' })).toEqual({ status: 403, body: { error: PAGE_GONE, code: 'page-closed' } });
    expect(made).toHaveLength(1);
  });

  it("starts New session in this work item…'s session with the draft's model, only with its provider, once per opId and model", async () => {
    const made: Array<[string | undefined, string | null]> = [];
    let scopes: PageScopes | null = null;
    const { answer, store } = setup({
      newItemSession: async (_workItemId, _prompt, provider, model, recorded) => {
        made.push([provider, model]);
        recorded(`new-${made.length}`);
        return { sessionId: `new-${made.length}` };
      },
      actor: () => 'sign-in',
      show: (key, workItemId) => void scopes!.select(key, workItemId),
    });
    const view = world();

    scopes = new PageScopes({ store: { workItem: (id) => store.work.workItem(id), ticket: (id) => store.work.ticket(id), sessionsFor: (workItemId) => store.sessions.sessionsFor(workItemId) }, newKey: () => 'pk' });
    stored(store, view);
    scopes.update(view.view);

    const page = scopes.openPage();

    scopes.select(page, 3);

    const ask = (body: Record<string, unknown>) => answer(PAGE_SESSION.path, { pageKey: page, scopeGen: scopes!.scope(page)!.scopeGen, text: 'Hi', ...body }, { key: page, scopes: scopes! });

    // A model needs the provider it was chosen for; a blank or overlong one is no model.
    expect(await ask({ opId: 'm', model: 'gpt-5.5' })).toEqual({ status: 400, body: { error: 'Choose a provider for the model.' } });
    expect((await ask({ opId: 'm', provider: 'codex', model: '  ' })).status).toBe(400);
    expect((await ask({ opId: 'm', provider: 'codex', model: 'x'.repeat(201) })).status).toBe(400);
    expect(made).toEqual([]);

    expect(await ask({ opId: 'm', provider: 'codex', model: 'gpt-5.5' })).toEqual({ status: 200, body: { workItemId: 3, sessionId: 'new-1' } });
    // Left out or null, the model is the one the session would start with otherwise.
    expect(await ask({ opId: 'd', provider: 'codex', model: null })).toMatchObject({ status: 200 });
    expect(made).toEqual([['codex', 'gpt-5.5'], ['codex', null]]);

    // A retry with the same model answers the first session; another model under the same opId is refused.
    expect(await ask({ opId: 'm', provider: 'codex', model: 'gpt-5.5' })).toEqual({ status: 200, body: { workItemId: 3, sessionId: 'new-1' } });
    expect((await ask({ opId: 'm', provider: 'codex', model: 'gpt-5.4' })).status).toBe(409);
    expect((await ask({ opId: 'm', provider: 'codex' })).status).toBe(409);
    expect(made).toHaveLength(2);

    // A Default send stored before a model could be chosen, under the key of its text and provider alone, answers a retry with its session.
    record(store.operations, operationKey('sign-in', 'new-conversation', 'old', [3, 'Hi', 'codex']), { workItemId: 3, sessionId: 'old-1' }, 1);
    expect(await ask({ opId: 'old', provider: 'codex' })).toEqual({ status: 200, body: { workItemId: 3, sessionId: 'old-1' } });
    expect(made).toHaveLength(2);
  });

  it('answers a retry sent while the start waits for the sessions it stopped with that start, and refuses its opId with other details', async () => {
    let finish: (() => void) | null = null;
    let starts = 0;
    let scopes: PageScopes | null = null;
    const { answer, store } = setup({
      newItemSession: (_workItemId, _prompt, _provider, _model, recorded) =>
        new Promise((resolve) => {
          starts++;
          finish = () => {
            recorded('new-1');
            resolve({ sessionId: 'new-1' });
          };
        }),
      actor: () => 'sign-in',
      show: (key, workItemId) => void scopes!.select(key, workItemId),
    });
    const view = world();

    scopes = new PageScopes({ store: { workItem: (id) => store.work.workItem(id), ticket: (id) => store.work.ticket(id), sessionsFor: (workItemId) => store.sessions.sessionsFor(workItemId) }, newKey: () => 'pk' });
    stored(store, view);
    scopes.update(view.view);

    const page = scopes.openPage();

    scopes.select(page, 3);

    const ask = (text: string) => answer(PAGE_SESSION.path, { pageKey: page, scopeGen: scopes!.scope(page)!.scopeGen, opId: 'w', text, provider: 'codex' }, { key: page, scopes: scopes! });
    const first = ask('Hi');
    const retry = ask('Hi');

    expect(await ask('Other')).toEqual({ status: 409, body: { error: OPERATION_REUSED } });
    finish!();
    expect(await first).toEqual({ status: 200, body: { workItemId: 3, sessionId: 'new-1' } });
    expect(await retry).toEqual(await first);
    expect(starts).toBe(1);
  });

  it('leaves the page on what it chose while the start waited, and shows the new session otherwise', async () => {
    let finish: (() => void) | null = null;
    let showing = 'work item 3';
    const shows: number[] = [];
    let scopes: PageScopes | null = null;
    const { answer, store } = setup({
      newItemSession: () => new Promise((resolve) => (finish = () => resolve({ sessionId: 'new-1' }))),
      actor: () => 'sign-in',
      show: (_key, workItemId) => void shows.push(workItemId),
      shown: () => showing,
    });
    const view = world();

    scopes = new PageScopes({ store: { workItem: (id) => store.work.workItem(id), ticket: (id) => store.work.ticket(id), sessionsFor: (workItemId) => store.sessions.sessionsFor(workItemId) }, newKey: () => 'pk' });
    stored(store, view);
    scopes.update(view.view);

    const page = scopes.openPage();

    scopes.select(page, 3);

    const ask = (opId: string) => answer(PAGE_SESSION.path, { pageKey: page, scopeGen: scopes!.scope(page)!.scopeGen, opId, text: 'Hi', provider: 'codex' }, { key: page, scopes: scopes! });
    const kept = ask('a');

    finish!();
    expect(await kept).toMatchObject({ status: 200 });
    expect(shows).toEqual([3]);

    const moved = ask('b');

    showing = 'work item 5';
    finish!();
    expect(await moved).toMatchObject({ status: 200 });
    expect(shows).toEqual([3]);
  });
});
