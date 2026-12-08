import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Session as StoredSession } from '@switchboard/core';
import { heldRecord } from '@switchboard/claude';
import { PAGE_COMMAND_PATH, READ_MS } from '@switchboard/core/route';
import type { Route } from '@switchboard/core/route';
import { absentOr, numberSchema, objectOf, stringSchema } from '@switchboard/core/schema';
import { NOT_SHOWN, PageScopes } from '../../access/pageScopes.js';
import type { WorkItemScope } from '../../access/pageScopes.js';
import { stored, world } from '../../conversation/test/conversationFixtures.js';
import { migrated } from '../../test/migrated.js';
import { NOW, session } from '../../test/viewFixtures.js';
import { handleRoute, handleSessionRoute, handleWorkItemRoute } from '../routeHandler.js';
import { COMMANDS, CONTEXT_DETAILS } from '@switchboard/protocol/sessionRoutes';
import { LOCAL_FILE, LOCAL_FILE_RAW } from '@switchboard/core/fileRoutes';
import { PICKER_FILES } from '@switchboard/core/sessionInputRoutes';
import type { ConversationService } from '../../conversation/conversation.js';
import { conversationRoutes } from '../../conversation/conversationRoutes.js';
import { pickerFilesRoute } from '../../files/filePicker.js';
import { localFileRoutes } from '../../files/localFileRoutes.js';
import type { LocalOpened } from '../../files/localFiles.js';
import type { RouteHandler } from '../routeHandler.js';

type Ids = { scopeGen?: number; sessionId?: string };

/** A route of the test's own that acts on `scope`, taking a scope generation and, when named, a session. */
function routeOf(scope: 'page' | 'work-item' | 'session'): Route<Ids, { done: true }> {
  return {
    method: 'POST',
    path: `${PAGE_COMMAND_PATH}test-${scope}`,
    input: objectOf<Ids>({ scopeGen: absentOr(numberSchema), sessionId: absentOr(stringSchema) }),
    response: objectOf<{ done: true }>({ done: { parse: (value) => (value === true ? { value: true } : { error: 'Expected true.' }) } }),
    access: { localOnly: false, scope },
    timeoutMs: READ_MS,
  };
}

/** World's work items in a store, and a page on work item 3, which shows session s3, at scope generation 1. */
function setup() {
  const store = migrated.open();
  const view = world();
  let keys = 0;
  const scopes = new PageScopes({ store: { workItem: (id) => store.work.workItem(id), ticket: (id) => store.work.ticket(id), sessionsFor: (workItemId) => store.sessions.sessionsFor(workItemId) }, newKey: () => `k${++keys}` });

  stored(store, view);
  scopes.update(view.view);

  const page = scopes.openPage();

  scopes.select(page, 3);
  return { store, view, scopes, page };
}

/** Starts session `id` of work item 3 in `cwd`, which becomes its current session, and binds the page to it unless `bind` is false. */
function started(t: ReturnType<typeof setup>, id: string, cwd: string, bind = true): void {
  t.store.sessions.insertSession(session({ id, workItemId: 3, cwd, providerRecord: heldRecord(true), startedAt: NOW + t.store.sessions.sessionsFor(3).length }) as StoredSession);

  if (bind) {
    t.scopes.update(t.view.view);
  }
}

describe('the router’s scope check', () => {
  it('refuses at startup a handler for a route that declares another scope', () => {
    const run = async () => ({ status: 200 as const, body: { done: true as const } });

    expect(() => handleRoute(routeOf('work-item'), run)).toThrow(`${PAGE_COMMAND_PATH}test-work-item declares the work-item scope, which this handler does not take.`);
    expect(() => handleWorkItemRoute(routeOf('session'), run)).toThrow('declares the session scope');
    expect(() => handleSessionRoute(routeOf('page'), run)).toThrow('declares the page scope');
    expect(() => handleWorkItemRoute(routeOf('work-item'), run)).not.toThrow();
  });

  it('runs no handler without the pages’ scopes, which only the page’s router has', async () => {
    const route = handleWorkItemRoute(routeOf('work-item'), async () => ({ status: 200, body: { done: true } }));

    await expect(route.answer({ scopeGen: 1 }, { key: 'k1', remote: false })).rejects.toThrow("needs the page's scopes");
  });

  const moves: Array<[string, (t: ReturnType<typeof setup>) => void]> = [
    ['another session selected', ({ scopes, page }) => void scopes.select(page, 2)],
    [
      'the session ended and a new one is current',
      ({ store, scopes, view }) => {
        store.sessions.updateSession('s3', { state: 'ended' });
        store.sessions.insertSession(session({ id: 's3b', workItemId: 3, cwd: 'D:/w3', providerRecord: heldRecord(true), startedAt: NOW + 1 }) as StoredSession);
        scopes.update(view.view);
      },
    ],
    [
      'the work item deleted',
      ({ store, scopes, view }) => {
        store.work.deleteWorkItem(3);
        scopes.update(view.view);
      },
    ],
  ];

  /** A route of `scope` whose handler waits until `release`, then answers why its scope no longer holds, or done. */
  function waiting(scope: 'work-item' | 'session') {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((done) => (release = done));
    const handle = async (_input: Ids, checked: WorkItemScope) => {
      await gate;
      return checked.recheck() ?? { status: 200 as const, body: { done: true as const } };
    };

    return { route: scope === 'work-item' ? handleWorkItemRoute(routeOf(scope), handle) : handleSessionRoute(routeOf(scope), handle), release: () => release() };
  }

  it.each(moves)('answers 409 scope-changed to a route that names no session once %s during its await', async (_name, move) => {
    for (const kind of ['work-item', 'session'] as const) {
      const t = setup();
      const { route, release } = waiting(kind);
      const answer = route.answer({ scopeGen: 1 }, { key: t.page, remote: false, scopes: t.scopes });

      await new Promise((done) => setTimeout(done, 0));
      move(t);
      release();
      expect(await answer).toEqual({ status: 409, body: { error: 'You switched to another session, so that was not done. Try again.', code: 'scope-changed' } });
    }
  });

  it('answers 409 to a session route that names neither its session nor a generation once a new session is current, and lets a work item read go on', async () => {
    const replace = ({ store, scopes, view }: ReturnType<typeof setup>) => {
      store.sessions.insertSession(session({ id: 's3b', workItemId: 3, cwd: 'D:/w3', providerRecord: heldRecord(true), startedAt: NOW + 1 }) as StoredSession);
      scopes.update(view.view);
    };
    const t = setup();
    const write = waiting('session');
    const read = waiting('work-item');
    const written = write.route.answer({}, { key: t.page, remote: false, scopes: t.scopes });
    const answered = read.route.answer({}, { key: t.page, remote: false, scopes: t.scopes });

    await new Promise((done) => setTimeout(done, 0));
    replace(t);
    write.release();
    read.release();
    expect(await written).toEqual({ status: 409, body: { error: 'You switched to another session, so that was not done. Try again.', code: 'scope-changed' } });
    expect(await answered).toEqual({ status: 200, body: { done: true } });
  });

  it('refuses a session write once the store has a newer session, before the page’s scope follows it', async () => {
    const t = setup();
    const refusedAt = (ids: Ids) => handleSessionRoute(routeOf('session'), async () => ({ status: 200, body: { done: true } })).answer(ids, { key: t.page, remote: false, scopes: t.scopes });
    const named = waiting('session');
    const unnamed = waiting('session');
    const read = waiting('work-item');
    const writes = [named.route.answer({ scopeGen: 1, sessionId: 's3' }, { key: t.page, remote: false, scopes: t.scopes }), unnamed.route.answer({ scopeGen: 1 }, { key: t.page, remote: false, scopes: t.scopes })];
    const reading = read.route.answer({ scopeGen: 1, sessionId: 's3' }, { key: t.page, remote: false, scopes: t.scopes });

    started(t, 's3b', 'D:/w3', false);
    named.release();
    unnamed.release();
    read.release();
    expect(await Promise.all(writes)).toEqual([{ status: 403, body: { error: NOT_SHOWN, code: 'out-of-scope' } }, { status: 409, body: { error: 'You switched to another session, so that was not done. Try again.', code: 'scope-changed' } }]);
    // A read of the session the page still shows goes on.
    expect(await reading).toEqual({ status: 200, body: { done: true } });
    // And a write that comes now is refused before its handler runs.
    expect(await refusedAt({ scopeGen: 1, sessionId: 's3' })).toEqual({ status: 403, body: { error: NOT_SHOWN, code: 'out-of-scope' } });
    expect(await refusedAt({ scopeGen: 1 })).toEqual({ status: 409, body: { error: 'You switched to another session, so that was not done. Try again.', code: 'scope-changed' } });
  });

  it('answers 403 to a route that names its session once the page shows another during its await, and passes one whose scope held', async () => {
    for (const kind of ['work-item', 'session'] as const) {
      const t = setup();
      const moved = waiting(kind);
      const kept = waiting(kind);
      const refused = moved.route.answer({ scopeGen: 1, sessionId: 's3' }, { key: t.page, remote: false, scopes: t.scopes });
      const done = kept.route.answer({ scopeGen: 1, sessionId: 's3' }, { key: t.page, remote: false, scopes: t.scopes });

      kept.release();
      expect(await done).toEqual({ status: 200, body: { done: true } });
      t.scopes.select(t.page, 2);
      moved.release();
      expect(await refused).toEqual({ status: 403, body: { error: NOT_SHOWN, code: 'out-of-scope' } });
    }
  });
});

describe('a read that answers after an await', () => {
  const changed = { status: 409, body: { error: 'You switched to another session, so that was not done. Try again.', code: 'scope-changed' } };
  /** The route's answer to page 'k1' when the page selects work item 2 once the route's scope was checked, before its read answers. */
  const movedDuring = async (handler: RouteHandler, query: Record<string, unknown>) => {
    const t = setup();
    const answer = handler.answer(query, { key: t.page, remote: false, scopes: t.scopes });

    t.scopes.select(t.page, 2);
    return answer;
  };

  it('answers no local file, and closes the file it opened, once the page moved while it opened', async () => {
    const closed: string[] = [];
    const opened = (name: string): LocalOpened => ({
      real: `D:/w3/${name}`,
      view: { path: `D:/w3/${name}`, name, kind: 'image', contents: null, tooLarge: false, size: 3, entries: null, more: false, modified: 1 },
      handle: { close: async () => void closed.push(name) } as unknown as LocalOpened['handle'],
    });
    const [file, raw] = localFileRoutes(async (_scope, target) => {
      await Promise.resolve();
      return opened(target);
    });

    expect(await movedDuring(file!, { path: 'a.png' })).toEqual({ status: 404, body: { error: 'No such file in this conversation’s folders.' } });
    expect(await movedDuring(raw!, { path: 'b.png' })).toEqual({ status: 404, body: { error: 'No such file in this conversation’s folders.' } });
    expect(closed).toEqual(['a.png', 'b.png']);
    expect(file!.route).toBe(LOCAL_FILE);
    expect(raw!.route).toBe(LOCAL_FILE_RAW);
  });

  it('opens a local file again for the session the page shows once it changed while the file opened, and closes the first', async () => {
    const t = setup();
    const opens: string[] = [];
    const closed: string[] = [];
    const [file] = localFileRoutes(async (scope, target) => {
      opens.push(`${scope.sessionId} ${scope.cwd}`);

      if (opens.length === 1) {
        started(t, 's3b', 'D:/w3b');
      }

      await Promise.resolve();
      return {
        real: `${scope.cwd}/${target}`,
        view: { path: `${scope.cwd}/${target}`, name: target, kind: 'markdown', contents: scope.sessionId, tooLarge: false, size: 2, entries: null, more: false, modified: 1 },
        handle: { close: async () => void closed.push(scope.sessionId!) } as unknown as LocalOpened['handle'],
      };
    });
    const answer = await file!.answer({ path: 'a.md' }, { key: t.page, remote: true, scopes: t.scopes });

    expect(answer).toMatchObject({ status: 200, body: { path: 'D:/w3b/a.md', contents: 's3b' } });
    expect(opens).toEqual(['s3 D:/w3', 's3b D:/w3b']);
    expect(closed).toEqual(['s3', 's3b']);
  });

  it('refuses a local file whose session changed again while it opened again, and closes both', async () => {
    const t = setup();
    const closed: string[] = [];
    let opens = 0;
    const [file] = localFileRoutes(async (scope, target) => {
      opens += 1;
      // The second change keeps the folder, so only the session tells it.
      started(t, opens === 1 ? 's3b' : 's3c', 'D:/w3b');
      await Promise.resolve();
      return {
        real: `${scope.cwd}/${target}`,
        view: { path: `${scope.cwd}/${target}`, name: target, kind: 'markdown', contents: scope.sessionId, tooLarge: false, size: 2, entries: null, more: false, modified: 1 },
        handle: { close: async () => void closed.push(scope.sessionId!) } as unknown as LocalOpened['handle'],
      };
    });
    const answer = await file!.answer({ path: 'a.md' }, { key: t.page, remote: true, scopes: t.scopes });

    expect(answer).toMatchObject({ status: 404 });
    expect(opens).toBe(2);
    expect(closed).toEqual(['s3', 's3b']);
  });

  it('finds a local file that only the folder of the session the page changed to while it opened holds', async () => {
    const t = setup();
    const [file] = localFileRoutes(async (scope, target) => {
      if (scope.sessionId === 's3') {
        started(t, 's3b', 'D:/w3b');
        return null;
      }

      return { real: `${scope.cwd}/${target}`, view: { path: `${scope.cwd}/${target}`, name: target, kind: 'markdown', contents: scope.sessionId, tooLarge: false, size: 2, entries: null, more: false, modified: 1 }, handle: null };
    });

    expect(await file!.answer({ path: 'a.md' }, { key: t.page, remote: true, scopes: t.scopes })).toMatchObject({ status: 200, body: { path: 'D:/w3b/a.md' } });
  });

  it('walks only the picker’s own folder: none once the page moved, and the new one once its work item moved to it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'scoped-picker-'));

    try {
      for (const [folder, name] of [['first', 'a.txt'], ['second', 'b.txt']]) {
        mkdirSync(join(dir, folder!));
        writeFileSync(join(dir, folder!, name!), '');
      }

      const moved = setup();

      started(moved, 's3t', join(dir, 'first'));

      const elsewhere = pickerFilesRoute().answer({ q: '' }, { key: moved.page, remote: false, scopes: moved.scopes });

      moved.scopes.select(moved.page, 2);
      expect(await elsewhere).toEqual(changed);

      const followed = setup();

      started(followed, 's3t', join(dir, 'first'));

      const there = pickerFilesRoute().answer({ q: '' }, { key: followed.page, remote: false, scopes: followed.scopes });

      started(followed, 's3u', join(dir, 'second'));
      expect(await there).toEqual({ status: 200, body: { files: [{ path: 'b.txt', dir: false }] } });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('answers no context details or commands once the page moved while the provider read them', async () => {
    const service = {
      contextDetails: async () => ({ status: 200, body: { details: {} } }),
      commands: async () => ({ status: 200, body: { commands: [] } }),
    } as unknown as ConversationService;
    const routes = conversationRoutes(service);
    const of = (route: RouteHandler['route']) => routes.find((one) => one.route === route)!;

    expect(await movedDuring(of(CONTEXT_DETAILS), { scopeGen: 1, sessionId: 's3' })).toEqual({ status: 403, body: { error: NOT_SHOWN, code: 'out-of-scope' } });
    expect(await movedDuring(of(COMMANDS), { scopeGen: 1, sessionId: 's3' })).toEqual({ status: 403, body: { error: NOT_SHOWN, code: 'out-of-scope' } });
  });
});
