import { BUILT_IN_PROVIDERS } from './providers.js';
import { BUILT_IN_CODE_HOSTS, BUILT_IN_PLUGINS } from './sourcePlugins.js';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Store } from '@switchboard/core/db/store';
import type { Source } from '@switchboard/domain/contract/source';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createServerApp } from '../root.js';
import { ClaudeConversationAdapter } from '@switchboard/claude';
import { busyWith, until } from './helpers.js';
import { useAppHome, fakeProviders, noCli, temp, toggleSource, writeSettings } from './appFixtures.js';
import { useServicesHome, deferred, fakeRunner, issue } from './servicesFixtures.js';
import { LINK_KINDS } from './linkKinds.js';
import { WORK_ACTIONS } from './workActions.js';

useAppHome();
useServicesHome();

/** A GitHub source whose poll and context read wait for the gates the test opens. */
function gatedSource(poll: Promise<void>, context: Promise<void>): Source {
  return {
    name: 'github',
    poll: async () => {
      await poll;
      return { tickets: [issue('7')] };
    },
    keyOfBranch: () => null,
    context: async () => {
      await context;
      return { context: 'Issue 7 text' };
    },
  };
}

/** The store methods called on a store after its `close`, recorded for every store while a test runs, and how many stores closed. */
const afterClose: string[] = [];
let closes = 0;
const closedStores = new WeakSet<object>();
const methods = Object.getOwnPropertyNames(Store.prototype).filter((name) => name !== 'constructor' && typeof Object.getOwnPropertyDescriptor(Store.prototype, name)?.value === 'function');
const originals = new Map(methods.map((name) => [name, (Store.prototype as unknown as Record<string, (...args: unknown[]) => unknown>)[name]!]));

beforeEach(() => {
  afterClose.length = 0;
  closes = 0;

  for (const [name, original] of originals) {
    (Store.prototype as unknown as Record<string, unknown>)[name] = function (this: object, ...args: unknown[]) {
      if (closedStores.has(this)) {
        afterClose.push(name);
      } else if (name === 'close') {
        closedStores.add(this);
        closes++;
      }

      return original.apply(this, args);
    };
  }
});

afterEach(() => {
  for (const [name, original] of originals) {
    (Store.prototype as unknown as Record<string, unknown>)[name] = original;
  }
});

/** Starts closing the app, and reports whether the close has finished; `done` also lets work the close left behind run for 50 ms. */
function closing(app: { close(): Promise<void> | void }) {
  let closed = false;
  const done = Promise.resolve(app.close())
    .then(() => {
      closed = true;
    })
    .then(() => new Promise((wait) => setTimeout(wait, 50)));

  return { done, closed: () => closed };
}

describe('stopping the server', () => {
  it('waits for a running source poll before it closes the store', async () => {
    writeSettings({ sessions: { installHooks: false }, sources: { github: { repoRoot: '' } } });
    const lines: string[] = [];
    const poll = deferred();
    const app = await createServerApp({ contributions: { providers: BUILT_IN_PROVIDERS, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: (line) => lines.push(line), deps: { exec: noCli, makeSource: () => ({ source: gatedSource(poll.promise, new Promise(() => {})) }) } });

    await toggleSource(app, { name: 'github', enabled: true });
    expect(busyWith(app.activity)).toEqual(['a source is being read']);

    const stop = closing(app);

    await new Promise((done) => setTimeout(done, 50));
    expect(stop.closed()).toBe(false);
    // A new operation is refused once the stop began.
    await expect(app.activity.run('a session is being started', async () => {})).rejects.toThrow('restarting');

    poll.resolve();
    await stop.done;

    expect(afterClose).toEqual([]);
    expect(lines.filter((line) => line.includes('stopped after waiting'))).toEqual([]);
    expect(closes).toBe(1);
  });

  it('waits for a running conversation read before it closes the store, and stops at its limit naming one that does not end', async () => {
    writeSettings({ sessions: { installHooks: false } });
    const lines: string[] = [];
    const read = deferred();
    const poll = vi.spyOn(ClaudeConversationAdapter.prototype, 'poll').mockImplementation(() => read.promise);

    try {
      const app = await createServerApp({ contributions: { providers: BUILT_IN_PROVIDERS, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: (line) => lines.push(line), deps: { exec: noCli } });

      await until(() => (busyWith(app.activity).includes('conversations are being read') ? true : null));

      const stop = closing(app);

      await new Promise((done) => setTimeout(done, 50));
      expect(stop.closed()).toBe(false);

      read.resolve();
      await stop.done;

      expect(afterClose).toEqual([]);
      expect(closes).toBe(1);
      expect(lines.filter((line) => line.includes('stopped after waiting'))).toEqual([]);

      const stuck = await createServerApp({ contributions: { providers: BUILT_IN_PROVIDERS, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: (line) => lines.push(line), deps: { exec: noCli } });

      const stuckRead = deferred();

      poll.mockImplementation(() => stuckRead.promise);
      await until(() => (busyWith(stuck.activity).includes('conversations are being read') ? true : null));
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

      try {
        const late = closing(stuck);

        await vi.advanceTimersByTimeAsync(29_000);
        expect(late.closed()).toBe(false);
        await vi.advanceTimersByTimeAsync(1_050);
        await late.done;
      } finally {
        vi.useRealTimers();
      }

      expect(lines).toContain('server: stopped after waiting 30 s; the store closes once this ends: conversations are being read');
      expect(closes).toBe(1);

      stuckRead.resolve();
      await until(() => (closes === 2 ? true : null));
      expect(afterClose).toEqual([]);
    } finally {
      poll.mockRestore();
    }
  });

  it('waits for a running triage, which the next server runs again', async () => {
    writeSettings({ sessions: { installHooks: false }, sources: { github: { repoRoot: '', triagePlaybook: 'triage:github' } }, playbooks: { 'triage:github': { description: 'Triage', kind: 'triage', template: 'Classify.' }, 'dev:develop': { description: 'Build it', template: 'Build.' } } });
    const context = deferred();
    const app = await createServerApp({ contributions: { providers: BUILT_IN_PROVIDERS, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli, makeSource: () => ({ source: gatedSource(Promise.resolve(), context.promise) }) } });

    await toggleSource(app, { name: 'github', enabled: true });
    await until(() => (busyWith(app.activity).includes('a triage is running') ? true : null));

    const stop = closing(app);

    await new Promise((done) => setTimeout(done, 50));
    expect(stop.closed()).toBe(false);

    context.resolve();
    await stop.done;

    expect(afterClose).toEqual([]);

    const store = Store.open(join(temp.home, '.switchboard', 'switchboard.db'));

    try {
      expect(store.work.workItem(1)?.status).toBe('triaging');
      expect(store.work.triage(1)).toMatchObject({ endedAt: null, error: null });
    } finally {
      store.close();
    }
  });

  it('waits for a running session start and records the started session', async () => {
    writeSettings({ sessions: { installHooks: true }, sources: { adhoc: { repoRoot: temp.home } } });
    const started = deferred();
    const runner = fakeRunner({
      start: async (action) => {
        await started.promise;
        return { shortId: `${action.sessionId}-short`, nativeSessionId: `${action.sessionId}-native` };
      },
    });
    const app = await createServerApp({ contributions: { providers: fakeProviders(runner), linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli } });

    app.services.flow.send({ type: 'adhoc', prompt: 'Build it', repoRoot: temp.home, start: true });
    await until(() => (busyWith(app.activity).includes('a session is starting') ? true : null));

    const stop = closing(app);

    await new Promise((done) => setTimeout(done, 50));
    expect(stop.closed()).toBe(false);

    started.resolve();
    await stop.done;

    expect(afterClose).toEqual([]);

    const store = Store.open(join(temp.home, '.switchboard', 'switchboard.db'));

    try {
      expect(store.sessions.sessionsFor(1).map((session) => [session.state, session.nativeSessionId])).toEqual([['running', expect.stringMatching(/-native$/)]]);
    } finally {
      store.close();
    }
  });

  it('applies no settings reload whose plugin import was running when the stop began, and reads no store after the close', async () => {
    writeSettings({ sessions: { installHooks: false } });
    const app = await createServerApp({ contributions: { providers: BUILT_IN_PROVIDERS, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: () => {}, deps: { exec: noCli } });
    const gate = deferred();
    const shared = globalThis as { acmeImporting?: boolean; acmeGate?: Promise<void> };

    shared.acmeGate = gate.promise;
    mkdirSync(join(temp.home, 'plugins'), { recursive: true });
    writeFileSync(join(temp.home, 'plugins', 'slow.mjs'), 'globalThis.acmeImporting = true; await globalThis.acmeGate; export default {};');
    writeSettings({ plugins: ['~/plugins/slow.mjs'], sessions: { installHooks: false } });

    try {
      await until(() => (shared.acmeImporting === true ? true : null));
      await app.close();
      gate.resolve();
      await new Promise((done) => setTimeout(done, 50));

      expect(afterClose).toEqual([]);
    } finally {
      delete shared.acmeImporting;
      delete shared.acmeGate;
    }
  });

  it('stops 30 seconds into a stop whose operation has not ended, naming it, and closes the store once it ends', async () => {
    writeSettings({ sessions: { installHooks: false }, sources: { github: { repoRoot: '' } } });
    const lines: string[] = [];
    const poll = deferred();
    const app = await createServerApp({ contributions: { providers: BUILT_IN_PROVIDERS, linkKinds: LINK_KINDS, workActions: WORK_ACTIONS }, sourcePlugins: BUILT_IN_PLUGINS, codeHosts: BUILT_IN_CODE_HOSTS, home: temp.home, log: (line) => lines.push(line), deps: { exec: noCli, makeSource: () => ({ source: gatedSource(poll.promise, new Promise(() => {})) }) } });

    await toggleSource(app, { name: 'github', enabled: true });
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });

    try {
      const stop = closing(app);

      await vi.advanceTimersByTimeAsync(29_000);
      expect(stop.closed()).toBe(false);

      // The deadline, then the 50 ms `done` waits.
      await vi.advanceTimersByTimeAsync(1_050);
      await stop.done;
    } finally {
      vi.useRealTimers();
    }

    expect(lines).toContain('server: stopped after waiting 30 s; the store closes once this ends: a source is being read');
    expect(closes).toBe(0);

    poll.resolve();
    await until(() => (closes === 1 ? true : null));
    expect(afterClose).toEqual([]);
  });
});
