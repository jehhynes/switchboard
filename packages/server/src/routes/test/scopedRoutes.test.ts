import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { Session as StoredSession } from '@volant/domain/model';
import { heldRecord } from '@volant/claude';
import { PAGE_COMMAND_PATH, READ_MS } from '@volant/shared/routes/route';
import type { Route } from '@volant/shared/routes/route';
import { absentOr, numberSchema, objectOf, stringSchema } from '@volant/shared/routes/schema';
import { NOT_SHOWN, PageScopes } from '../../access/pageScopes.js';
import type { WorkItemScope } from '../../access/pageScopes.js';
import { stored, world } from '../../conversation/test/conversationFixtures.js';
import { migrated } from '../../test/migrated.js';
import { NOW, session } from '../../test/viewFixtures.js';
import { handleRoute, handleSessionRoute, handleWorkItemRoute } from '../routeHandler.js';
import { COMMANDS, CONTEXT_DETAILS } from '@volant/shared/routes/sessionRoutes';
import { LOCAL_FILE, LOCAL_FILE_RAW, shownIn } from '@volant/shared/routes/fileRoutes';
import { PICKER_FILES } from '@volant/shared/routes/sessionInputRoutes';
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

  /** Each way the page's scope moves while a read awaits, and none, given another folder to move to. */
  const scopeMoves: Array<[string, ((t: ReturnType<typeof setup>, folder: string) => void) | null]> = [
    // The new session runs in the same folder, so only the session tells it.
    ['its session changed', (t) => started(t, 's3b', t.store.sessions.sessionsFor(3).at(-1)!.cwd)],
    [
      'its folder changed',
      (t, folder) => {
        t.store.sessions.updateSession(t.store.sessions.sessionsFor(3).at(-1)!.id, { cwd: folder });
        t.scopes.update(t.view.view);
      },
    ],
    ['it opened another work item', (t) => void t.scopes.select(t.page, 2)],
    ['nothing moved', null],
  ];

  it.each(scopeMoves)('answers a local file and its bytes in the scope the page shows now: %s while it opened', async (name, move) => {
    for (const raw of [false, true]) {
      const t = setup();
      const opened: Array<string | null> = [];
      const closed: string[] = [];
      const [file, bytes] = localFileRoutes(async (scope, target) => {
        const real = `${scope.cwd}/${target}`;

        if (opened.push(scope.cwd) === 1) {
          move?.(t, 'D:/w3b');
        }

        await Promise.resolve();
        return {
          real,
          view: { path: real, name: target, kind: 'image', contents: null, tooLarge: false, size: 3, entries: null, more: false, modified: 1 },
          handle: { close: async () => void closed.push(real) } as unknown as LocalOpened['handle'],
        };
      });
      const answer = await (raw ? bytes! : file!).answer({ path: 'a.png' }, { key: t.page, remote: false, scopes: t.scopes });

      if (name === 'it opened another work item') {
        expect(answer).toEqual(changed);
        expect(opened).toEqual(['D:/w3']);
        expect(closed).toEqual(['D:/w3/a.png']);
        continue;
      }

      // A new session or folder of the same work item opens the file once more, in the scope now.
      const cwd = name === 'its folder changed' ? 'D:/w3b' : 'D:/w3';
      const again = move === null ? [] : ['D:/w3/a.png'];

      expect(answer).toMatchObject(raw ? { status: 200, body: null, file: { mime: 'image/png', size: 3 } } : { status: 200, body: { path: `${cwd}/a.png` } });
      expect(opened).toEqual(move === null ? ['D:/w3'] : ['D:/w3', cwd]);
      // The first open's handle is closed; the bytes are sent from the answered open's handle, so only the view's is closed.
      expect(closed).toEqual(raw ? again : [...again, `${cwd}/a.png`]);
    }
  });

  it('refuses a local file whose folder moved again while it was opened once more, and opens it no third time', async () => {
    const t = setup();
    const opened: Array<string | null> = [];
    const [file] = localFileRoutes(async (scope) => {
      opened.push(scope.cwd);
      t.store.sessions.updateSession(t.store.sessions.sessionsFor(3).at(-1)!.id, { cwd: `D:/w3-${opened.length}` });
      t.scopes.update(t.view.view);
      return null;
    });

    expect(await file!.answer({ path: 'a.png' }, { key: t.page, remote: false, scopes: t.scopes })).toEqual(changed);
    expect(opened).toEqual(['D:/w3', 'D:/w3-1']);
  });

  it.each(scopeMoves)('answers a file asked for the session and folder the page showed only from them: %s while it opened', async (name, move) => {
    for (const raw of [false, true]) {
      const t = setup();
      const closed: string[] = [];
      const [file, bytes] = localFileRoutes(async (scope, target) => {
        const real = `${scope.cwd}/${target}`;

        if (closed.length === 0 && real === 'D:/w3/a.png') {
          move?.(t, 'D:/w3b');
        }

        await Promise.resolve();
        return {
          real,
          view: { path: real, name: target, kind: 'image', contents: null, tooLarge: false, size: 3, entries: null, more: false, modified: 1 },
          handle: { close: async () => void closed.push(real) } as unknown as LocalOpened['handle'],
        };
      });
      const answer = await (raw ? bytes! : file!).answer({ path: 'a.png', shown: shownIn('s3', 'D:/w3') }, { key: t.page, remote: false, scopes: t.scopes });

      // Once the page shows another session or folder, the file read there is not this address's.
      expect(answer).toMatchObject(name === 'nothing moved' ? { status: 200 } : changed);
    }
  });

  it('refuses a file asked for a session or folder the page no longer shows, before any move', async () => {
    const t = setup();
    const [file] = localFileRoutes(async () => ({ real: 'D:/w3/a.png', view: { path: 'D:/w3/a.png', name: 'a.png', kind: 'image', contents: null, tooLarge: false, size: 3, entries: null, more: false, modified: 1 }, handle: null }));

    expect(await file!.answer({ path: 'a.png', shown: shownIn('s3', 'D:/elsewhere') }, { key: t.page, remote: false, scopes: t.scopes })).toEqual(changed);
    expect(await file!.answer({ path: 'a.png', shown: shownIn('s9', 'D:/w3') }, { key: t.page, remote: false, scopes: t.scopes })).toEqual(changed);
    expect(await file!.answer({ path: 'a.png', shown: shownIn('s3', 'D:/w3') }, { key: t.page, remote: false, scopes: t.scopes })).toMatchObject({ status: 200 });
  });

  it('declares the local file routes it answers', () => {
    const [file, raw] = localFileRoutes(async () => null);

    expect(file!.route).toBe(LOCAL_FILE);
    expect(raw!.route).toBe(LOCAL_FILE_RAW);
  });

  it.each(scopeMoves)('lists the picker’s files in the scope the page shows now: %s while it walked the folder', async (name, move) => {
    const dir = mkdtempSync(join(tmpdir(), 'scoped-picker-'));

    try {
      for (const [folder, name] of [['first', 'a.txt'], ['second', 'b.txt']]) {
        mkdirSync(join(dir, folder!));
        writeFileSync(join(dir, folder!, name!), '');
      }

      const t = setup();

      started(t, 's3t', join(dir, 'first'));

      const answer = pickerFilesRoute().answer({ q: '' }, { key: t.page, remote: false, scopes: t.scopes });

      move?.(t, join(dir, 'second'));
      // A new session or folder of the same work item walks the folder once more, in the scope now.
      const listed = name === 'its folder changed' ? 'b.txt' : 'a.txt';

      expect(await answer).toEqual(name === 'it opened another work item' ? changed : { status: 200, body: { files: [{ path: listed, dir: false }] } });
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
