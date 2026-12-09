import { afterEach, describe, expect, it } from 'vitest';
import { sessionViewOf } from '@switchboard/domain/providers/provider';
import type { Session } from '@switchboard/domain/model';
import type { ProviderSessionView } from '@switchboard/domain/contract/provider';
import { CODEX_TERMINAL, NOT_THREAD, threadRecord } from '@switchboard/codex';
import { CLAUDE_TERMINAL, NOT_HELD, heldRecord } from '@switchboard/claude';
import { PageConsole } from '../console.js';
import { CONSOLE_INPUT_CHARS } from '@switchboard/shared/routes/sessionInputRoutes';
import type { HeldViewHandlers } from '../heldSessions.js';
import { SESSION_RELAUNCHED } from '../../sessions/heldSessions.js';
import { BUILT_IN_PROVIDERS } from '../../test/providers.js';
import { checkScope, NOT_SHOWN, NOTHING_OPEN, PageScopes } from '../../access/pageScopes.js';
import { stored, world } from '../../conversation/test/conversationFixtures.js';
import { migrated } from '../../test/migrated.js';
import { NOW as VIEW_NOW, session } from '../../test/viewFixtures.js';
import type { PageScope, ScopeSource } from '../../access/pageScopes.js';
import { consoleInputVia, scopedBy } from '../../conversation/test/sessionRouteCalls.js';

const held = (patch: Partial<Session> = {}): Session => ({ id: 's1', provider: 'claude', nativeSessionId: null, shortId: null, providerRecord: heldRecord(true), launchId: 'L1', state: 'idle', ...patch }) as unknown as Session;
/** Why the page has no console for `session`, as its provider says. */
const noConsole = (session: Session): string | null => sessionViewOf(BUILT_IN_PROVIDERS, session).noConsole;

function setup(providerView: (session: Session) => ProviderSessionView = session => sessionViewOf(BUILT_IN_PROVIDERS, session)) {
  const scopes = new Map<string, Partial<PageScope>>([['page-1', { sessionId: 's1', scopeGen: 3 }]]);
  const sessions = new Map<string, Session>([['s1', held()]]);
  const calls: string[] = [];
  const views: Array<{ session: string; handlers: HeldViewHandlers; closed: boolean }> = [];
  let viewError: string | null = null;
  let reserveRefused: string | null = null;
  let reserveGate: Promise<void> = Promise.resolve();
  let writeError: string | null = null;
  // Every page shows work item 1.
  const source: ScopeSource = {
    isPage: (key) => key.startsWith('page-'),
    scope: (key) => (scopes.has(key) ? ({ key, workItemId: 1, ...scopes.get(key) } as PageScope) : null),
    storedSession: () => 'current',
  };
  const pageConsole = new PageConsole({
    isPage: (key) => source.isPage(key),
    scope: (key) => source.scope(key),
    session: (id) => sessions.get(id) ?? null,
    providerView,
    view: async (session, handlers) => {
      if (viewError !== null) {
        throw new Error(viewError);
      }

      const view = { session, handlers, closed: false };

      views.push(view);
      return { close: () => (view.closed = true) };
    },
    reserve: async (sessionId, launch) => {
      await reserveGate;

      if (reserveRefused !== null) {
        return { refused: reserveRefused };
      }

      calls.push(`reserve ${sessionId} ${launch}`);
      return { current: () => true, release: () => calls.push(`release ${sessionId}`) };
    },
    write: async (session, data) => {
      if (writeError !== null) {
        throw new Error(writeError);
      }

      calls.push(`write ${session} ${JSON.stringify(data)}`);
    },
    size: async (session, cols, rows) => calls.push(`size ${session} ${cols}x${rows}`),
    log: () => undefined,
  });
  const stream = () => {
    const events: Array<[string, unknown]> = [];
    let ended = 0;
    let full = false;

    return {
      events,
      ended: () => ended,
      fill: () => (full = true),
      send: (event: string, data: unknown) => {
        events.push([event, data]);
        return !full;
      },
      end: () => ended++,
    };
  };

  scopedBy(pageConsole, source);

  /** Opens page-1's console on `sessionId` once the router's scope check passed, as the console route does. */
  const open = (sessionId: string, send: (event: string, data: unknown) => boolean, end: () => void) => {
    const scope = checkScope(source, 'page-1', 'work-item', { sessionId });

    if (!('recheck' in scope)) {
      throw new Error(`The router refuses: ${scope.body.error}`);
    }

    return pageConsole.open({ ...scope, sessionId }, send, end);
  };

  return {
    pageConsole,
    open,
    scopes,
    sessions,
    calls,
    views,
    stream,
    failView: (why: string) => (viewError = why),
    refuseReserve: (why: string) => (reserveRefused = why),
    failWrite: (why: string) => (writeError = why),
    holdReserve: () => {
      let open = (): void => undefined;

      reserveGate = new Promise((done) => (open = done));
      return () => open();
    },
  };
}

const tick = (): Promise<void> => new Promise((done) => setTimeout(done, 0));
let current: PageConsole | null = null;

afterEach(() => {
  current?.close();
  current = null;
});

describe('the page console stream', () => {
  it('sends the session provider’s terminal colours before its output', async () => {
    const descriptor = { lightColors: { text: { '#123456': '#654321' }, background: { '#112233': '#ccddee' } } };
    const t = setup(session => ({ ...sessionViewOf(BUILT_IN_PROVIDERS, held()), displayId: session.id, console: descriptor }));
    t.sessions.set('s1', held({ provider: 'acme' }));
    const s = t.stream();
    current = t.pageConsole;
    t.open('s1', s.send, s.end);
    await tick();
    t.views[0]!.handlers.onData('screen');
    expect(s.events).toEqual([['terminal', descriptor], ['data', { data: 'screen' }]]);
  });

  it("streams the shown session's size, screen and output, and ends when the page moves to another conversation", async () => {
    const t = setup();
    const s = t.stream();

    current = t.pageConsole;

    const opened = t.open('s1', s.send, s.end);

    expect('close' in opened).toBe(true);
    await tick();
    expect(t.views.map((view) => view.session)).toEqual(['s1']);
    t.views[0]!.handlers.onSize(120, 40);
    t.views[0]!.handlers.onData('screen');
    t.views[0]!.handlers.onReplayed();
    t.views[0]!.handlers.onExit(0);
    expect(s.events).toEqual([
      ['terminal', CLAUDE_TERMINAL],
      ['size', { cols: 120, rows: 40 }],
      ['data', { data: 'screen' }],
      ['replayed', {}],
      ['exited', { exitCode: 0 }],
    ]);
    t.pageConsole.check();
    expect(t.pageConsole.size).toBe(1);
    t.scopes.set('page-1', { sessionId: 's2', scopeGen: 4 });
    t.pageConsole.check();
    expect(t.views[0]!.closed).toBe(true);
    expect(s.ended()).toBe(1);
    expect(t.pageConsole.size).toBe(0);
  });

  it('delivers nothing once the page shows another conversation or the session runs under another launch, and ends the stream', async () => {
    const t = setup();

    current = t.pageConsole;

    const moved = t.stream();

    t.open('s1', moved.send, moved.end);
    await tick();
    t.scopes.set('page-1', { sessionId: 's2', scopeGen: 4 });
    t.views[0]!.handlers.onData('secret');
    expect(moved.events).toEqual([['terminal', CLAUDE_TERMINAL]]);
    expect(moved.ended()).toBe(1);
    expect(t.views[0]!.closed).toBe(true);

    // Away and back again between two events: the old stream still ends, since the page opens a new one.
    t.scopes.set('page-1', { sessionId: 's1', scopeGen: 5 });

    const back = t.stream();

    t.open('s1', back.send, back.end);
    await tick();
    t.scopes.set('page-1', { sessionId: 's1', scopeGen: 7 });
    t.views[1]!.handlers.onData('after a round trip');
    expect(back.events).toEqual([['terminal', CLAUDE_TERMINAL]]);
    expect(back.ended()).toBe(1);

    const resumed = t.stream();

    t.open('s1', resumed.send, resumed.end);
    await tick();
    t.sessions.set('s1', held({ launchId: 'L2' }));
    t.views[2]!.handlers.onData('new launch');
    expect(resumed.events).toEqual([['terminal', CLAUDE_TERMINAL]]);
    expect(resumed.ended()).toBe(1);
  });

  it('says why a session has no console: not held, not a Codex thread, a Codex thread not started yet, or a holder that cannot show it', async () => {
    const t = setup();

    current = t.pageConsole;
    t.sessions.set('s1', held({ provider: 'codex', providerRecord: threadRecord(null), nativeSessionId: null }));

    const codex = t.stream();

    t.open('s1', codex.send, codex.end);
    expect(codex.events).toEqual([['unavailable', { reason: 'This Codex session has no thread yet, so it has no console.' }]]);
    expect(codex.ended()).toBe(1);
    expect(t.views).toEqual([]);
    expect(noConsole(held({ provider: 'codex', providerRecord: null }))).toBe(NOT_THREAD);
    expect(noConsole(held())).toBeNull();
    // A Claude session Switchboard did not hold, such as one an earlier server ran in the background, has none, ended or not.
    expect(noConsole(held({ providerRecord: null, state: 'ended', provider: 'claude', nativeSessionId: 'n1' }))).toBe(NOT_HELD);
    expect(noConsole(held({ providerRecord: null, state: 'idle', provider: 'claude', nativeSessionId: 'n1' }))).toBe(NOT_HELD);

    // A Codex app-server session with a thread has its console: the view starts its Codex terminal.
    t.sessions.set('s1', held({ provider: 'codex', providerRecord: threadRecord(null), nativeSessionId: 'thread-1' }));

    const thread = t.stream();

    t.open('s1', thread.send, thread.end);
    await tick();
    expect(t.views.map((view) => view.session)).toEqual(['s1']);
    t.views[0]!.handlers.onData('codex');
    expect(thread.events).toEqual([['terminal', CODEX_TERMINAL], ['data', { data: 'codex' }]]);
    t.scopes.set('page-1', { sessionId: 's2', scopeGen: 4 });
    t.pageConsole.check();
    t.scopes.set('page-1', { sessionId: 's1', scopeGen: 3 });

    t.sessions.set('s1', held());
    t.failView('The terminal holder is from an older build and cannot show its sessions here.');

    const older = t.stream();

    t.open('s1', older.send, older.end);
    await tick();
    expect(older.events).toEqual([['terminal', CLAUDE_TERMINAL], ['unavailable', { reason: 'The terminal holder is from an older build and cannot show its sessions here.' }]]);
    expect(older.ended()).toBe(1);
    expect(t.pageConsole.size).toBe(0);
  });

  it('ends a stream that falls behind, and one the holder closed, with why', async () => {
    const t = setup();

    current = t.pageConsole;

    const slow = t.stream();

    t.open('s1', slow.send, slow.end);
    await tick();
    slow.fill();
    t.views[0]!.handlers.onData('a lot');
    expect(t.views[0]!.closed).toBe(true);
    expect(slow.ended()).toBe(1);
    t.views[0]!.handlers.onData('more');
    expect(slow.events.filter(([event]) => event === 'data')).toHaveLength(1);

    const lost = t.stream();

    t.open('s1', lost.send, lost.end);
    await tick();
    t.views[1]!.handlers.onClose('The terminal holder closed the connection.');
    expect(lost.events.at(-1)).toEqual(['closed', { error: 'The terminal holder closed the connection.' }]);
    expect(lost.ended()).toBe(1);
  });

  it('closes a viewer that opens after the stream ended', async () => {
    const t = setup();

    current = t.pageConsole;

    const s = t.stream();
    const opened = t.open('s1', s.send, s.end) as { close(): void };

    opened.close();
    await tick();
    expect(t.views[0]!.closed).toBe(true);
  });
});

describe('the page console keys', () => {
  const keys = { pageKey: 'page-1', scopeGen: 3, opId: 'o1', sessionId: 's1', launch: 'L1', data: '\u001b' };

  it('checks the page again once the reservation is held, typing nothing when it moved meanwhile', async () => {
    const t = setup();

    current = t.pageConsole;

    const release = t.holdReserve();
    const answer = consoleInputVia(t.pageConsole, { ...keys, cols: 100, rows: 30 });

    await tick();
    t.scopes.set('page-1', { sessionId: 's2', scopeGen: 4 });
    release();
    expect(await answer).toEqual({ status: 403, body: { error: 'This page now shows another work item or session, so that was not done. Check what it shows and try again.', code: 'out-of-scope' } });
    expect(t.calls).toEqual(['reserve s1 L1', 'release s1']);

    t.scopes.set('page-1', { sessionId: 's1', scopeGen: 4 });

    const relaunch = t.holdReserve();
    const relaunched = consoleInputVia(t.pageConsole, { ...keys, opId: 'o2', scopeGen: 4 });

    await tick();
    t.sessions.set('s1', held({ launchId: 'L2' }));
    relaunch();
    expect(await relaunched).toEqual({ status: 409, body: { error: SESSION_RELAUNCHED } });
    expect(t.calls.filter((call) => call.startsWith('write') || call.startsWith('size'))).toEqual([]);
  });

  it("types the keys as keys typed in a terminal, under the session's reservation, resizing first only when the console says its size", async () => {
    const t = setup();

    current = t.pageConsole;
    expect(await consoleInputVia(t.pageConsole, keys)).toEqual({ status: 200, body: { done: true } });
    expect(await consoleInputVia(t.pageConsole, { ...keys, opId: 'o2', data: 'ls\r', cols: 100, rows: 30 })).toEqual({ status: 200, body: { done: true } });
    expect(await consoleInputVia(t.pageConsole, { ...keys, opId: 'o3', data: '', cols: 90, rows: 30 })).toEqual({ status: 200, body: { done: true } });
    expect(t.calls).toEqual([
      'reserve s1 L1',
      'write s1 "\\u001b"',
      'release s1',
      'reserve s1 L1',
      'size s1 100x30',
      'write s1 "ls\\r"',
      'release s1',
      'reserve s1 L1',
      'size s1 90x30',
      'release s1',
    ]);
  });

  it('types the keys into an earlier session the page shows, as into its current one', async () => {
    const t = setup();

    current = t.pageConsole;
    t.scopes.set('page-1', { sessionId: 's1', scopeGen: 3, earlier: true });
    expect(await consoleInputVia(t.pageConsole, keys)).toEqual({ status: 200, body: { done: true } });
    expect(t.calls).toEqual(['reserve s1 L1', 'write s1 "\\u001b"', 'release s1']);
  });

  it('types a repeated opId once, and one page\'s keys in the order sent', async () => {
    const t = setup();

    current = t.pageConsole;

    const answers = await Promise.all([consoleInputVia(t.pageConsole, { ...keys, data: 'a' }), consoleInputVia(t.pageConsole, { ...keys, opId: 'o2', data: 'b' }), consoleInputVia(t.pageConsole, { ...keys, data: 'a' })]);

    expect(answers.map((answer) => answer.status)).toEqual([200, 200, 200]);
    expect(t.calls.filter((call) => call.startsWith('write'))).toEqual(['write s1 "a"', 'write s1 "b"']);
  });

  it('refuses malformed keys, another window, a stale scopeGen, another launch, a session not held and a refused reservation, typing nothing', async () => {
    const t = setup();

    current = t.pageConsole;
    expect((await consoleInputVia(t.pageConsole, { ...keys, data: '' })).status).toBe(400);
    expect((await consoleInputVia(t.pageConsole, { ...keys, data: 'x'.repeat(CONSOLE_INPUT_CHARS + 1) })).status).toBe(400);
    expect((await consoleInputVia(t.pageConsole, { ...keys, cols: 80 })).status).toBe(400);
    expect((await consoleInputVia(t.pageConsole, { ...keys, cols: 0, rows: 30 })).status).toBe(400);
    expect((await consoleInputVia(t.pageConsole, { ...keys, opId: '' })).status).toBe(400);
    expect(await consoleInputVia(t.pageConsole, { ...keys, opId: 'a', pageKey: 'window-1' })).toEqual({ status: 403, body: { error: "This page's connection to the server ended, so that was not done. Try again once it reconnects, or reload the page.", code: 'page-closed' } });
    expect(await consoleInputVia(t.pageConsole, { ...keys, opId: 'b', sessionId: 's2' })).toEqual({ status: 403, body: { error: 'This page now shows another work item or session, so that was not done. Check what it shows and try again.', code: 'out-of-scope' } });
    expect((await consoleInputVia(t.pageConsole, { ...keys, opId: 'c', scopeGen: 2 })).status).toBe(409);
    expect(await consoleInputVia(t.pageConsole, { ...keys, opId: 'd', launch: 'L0' })).toEqual({ status: 409, body: { error: SESSION_RELAUNCHED } });
    t.sessions.set('s1', held({ provider: 'codex', providerRecord: threadRecord(null), nativeSessionId: null }));
    expect((await consoleInputVia(t.pageConsole, { ...keys, opId: 'e' })).status).toBe(409);
    t.sessions.set('s1', held());
    t.refuseReserve('The session has ended.');
    expect(await consoleInputVia(t.pageConsole, { ...keys, opId: 'f' })).toEqual({ status: 409, body: { error: 'The session has ended.' } });
    expect(t.calls).toEqual([]);
  });

  it('answers a write the holder refused with why, and releases the reservation', async () => {
    const t = setup();

    current = t.pageConsole;
    t.failWrite('Session s1 has ended.');
    expect(await consoleInputVia(t.pageConsole, keys)).toEqual({ status: 409, body: { error: 'The keys were not typed: Session s1 has ended.' } });
    expect(t.calls).toEqual(['reserve s1 L1', 'release s1']);
  });
});

describe('console keys whose page moves while they wait for the session’s lane', () => {
  /** World's work items in a store, a page on work item 3's session s3, and a console whose reservation waits until `release`. */
  function world3() {
    const store = migrated.open();
    const view = world();
    let keys = 0;
    const scopes = new PageScopes({ store: { workItem: (id) => store.work.workItem(id), ticket: (id) => store.work.ticket(id), sessionsFor: (workItemId) => store.sessions.sessionsFor(workItemId) }, newKey: () => `k${++keys}` });
    const calls: string[] = [];
    let release: () => void = () => undefined;
    const gate = new Promise<void>((done) => (release = done));
    const pageConsole = new PageConsole({
      isPage: (key) => scopes.isPage(key),
      scope: (key) => scopes.scope(key),
      session: (id) => store.sessions.session(id),
      providerView: (session) => sessionViewOf(BUILT_IN_PROVIDERS, session),
      view: async () => ({ close: () => undefined }),
      reserve: async (sessionId) => {
        await gate;
        calls.push(`reserve ${sessionId}`);
        return { current: () => true, release: () => calls.push(`release ${sessionId}`) };
      },
      write: async (session, data) => calls.push(`write ${session} ${JSON.stringify(data)}`),
      size: async () => undefined,
      log: () => undefined,
    });

    stored(store, view);
    scopes.update(view.view);
    scopedBy(pageConsole, scopes);

    const page = scopes.openPage();

    scopes.select(page, 3);
    current = pageConsole;
    return { store, view, scopes, page, pageConsole, calls, release };
  }

  const moves: Array<[string, (t: ReturnType<typeof world3>) => void, { error: string; code: string }]> = [
    ['another session selected', ({ scopes, page }) => void scopes.select(page, 2), { error: NOT_SHOWN, code: 'out-of-scope' }],
    [
      'the session ended and a new one is current',
      ({ store, scopes, view }) => {
        store.sessions.updateSession('s3', { state: 'ended' });
        store.sessions.insertSession(session({ id: 's3b', workItemId: 3, cwd: 'D:/w3', providerRecord: heldRecord(true), startedAt: VIEW_NOW + 1 }) as Session);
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

  it.each(moves)('types nothing once %s, refused as the page’s scope', async (_name, move, refusal) => {
    const t = world3();
    const typed = consoleInputVia(t.pageConsole, { pageKey: t.page, scopeGen: 1, opId: 'o', sessionId: 's3', launch: null, data: 'y' });

    await tick();
    move(t);
    t.release();
    expect(await typed).toEqual({ status: 403, body: refusal });
    expect(t.calls).toEqual(['reserve s3', 'release s3']);
  });

  it('answers a retried opId as the router first refused it, though the page moved since', async () => {
    const t = world3();
    const stale = { pageKey: t.page, scopeGen: 0, opId: 'o', sessionId: 's3', launch: null, data: 'y' };

    t.release();
    expect(await consoleInputVia(t.pageConsole, stale)).toEqual({ status: 409, body: { error: 'You switched to another session, so that was not done. Try again.', code: 'scope-changed' } });
    t.scopes.select(t.page, 2);
    expect(await consoleInputVia(t.pageConsole, stale)).toEqual({ status: 409, body: { error: 'You switched to another session, so that was not done. Try again.', code: 'scope-changed' } });
    expect(t.calls).toEqual([]);
  });

  it('types the keys when the page still shows the session', async () => {
    const t = world3();
    const typed = consoleInputVia(t.pageConsole, { pageKey: t.page, scopeGen: 1, opId: 'o', sessionId: 's3', launch: null, data: 'y' });

    t.release();
    expect(await typed).toEqual({ status: 200, body: { done: true } });
    expect(t.calls).toEqual(['reserve s3', 'write s3 "y"', 'release s3']);
  });
});
