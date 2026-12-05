import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readModel } from '../readModel.js';
import { BUILT_IN_PROVIDERS } from '../../runtime.js';
import { buildSnapshot } from '../snapshot.js';
import { SnapshotBuilder } from '../snapshotBuilder.js';
import type { Built } from '../snapshotBuilder.js';
import { inputs, storeWithItem, T0, until } from './snapshotFixtures.js';
import { LINK_KINDS } from '../../test/linkKinds.js';
import { WORK_ACTIONS } from '../../test/workActions.js';


let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'snapshot-builder-'));
});

afterEach(() => {
  // Windows can hold a file just closed for a moment longer, as its scanner reads it.
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});


describe('buildSnapshot', () => {
  it("carries the registered providers, and names each work item's provider: its latest session's, else the one it starts in", () => {
    const store = storeWithItem();
    const codex = { ...inputs(), settings: { ...inputs().settings, sessions: { ...inputs().settings.sessions, provider: 'codex' } } };

    try {
      expect(buildSnapshot(store, inputs(), BUILT_IN_PROVIDERS).providers.map((one) => one.id)).toEqual(['claude', 'codex']);
      expect(buildSnapshot(store, codex, BUILT_IN_PROVIDERS).workItems[0]).toMatchObject({ latestProvider: 'codex', providerLabels: { claude: 'Claude', codex: 'Codex' } });

      store.sessions.insertSession({ id: 's1', workItemId: 1, kind: 'task', provider: 'claude', cwd: '', state: 'ended', stateAt: T0, stateDetail: null, outcome: null, outcomeDetail: null, startedAt: T0, endedAt: T0, released: false, releasing: false, question: null, reports: [], retiredIds: [], nativeSessionId: null, shortId: null });
      expect(buildSnapshot(store, codex, BUILT_IN_PROVIDERS).workItems[0]!.latestProvider).toBe('claude');
    } finally {
      store.close();
    }
  });
});

describe('SnapshotBuilder', () => {
  it('builds once for changes that come together, and again for a change during a build', async () => {
    const store = storeWithItem();
    const built: Built[] = [];
    let reads = 0;
    const builder = new SnapshotBuilder({
      inputs: () => (reads++, inputs()),
      inThread: (given) => ({ snapshot: buildSnapshot(store, given, BUILT_IN_PROVIDERS), model: readModel(buildSnapshot(store, given, BUILT_IN_PROVIDERS), given.now, 'C:/w', LINK_KINDS, WORK_ACTIONS) }),
      onBuilt: (one) => {
        built.push(one);

        if (built.length === 1) {
          builder.schedule();
        }
      },
      worker: null,
      now: () => T0,
      log: () => undefined,
    });

    expect(builder.inThread).toBe(true);
    builder.schedule();
    builder.schedule();
    builder.schedule();
    await until(() => built.length === 2);
    await new Promise((done) => setTimeout(done, 50));
    expect(built).toHaveLength(2);
    expect(reads).toBe(2);
    expect(built[0]!.snapshot.workItems.map((item) => item.ticket.title)).toEqual(['Built in a worker']);
    expect(builder.latest()).toBe(built[1]);
    await builder.close();
  });

  it('builds on the main thread once its worker fails, and says so once', async () => {
    const store = storeWithItem();
    const built: Built[] = [];
    const logs: string[] = [];
    const builder = new SnapshotBuilder({
      inputs,
      inThread: (given) => ({ snapshot: buildSnapshot(store, given, BUILT_IN_PROVIDERS), model: readModel(buildSnapshot(store, given, BUILT_IN_PROVIDERS), given.now, 'C:/w', LINK_KINDS, WORK_ACTIONS) }),
      onBuilt: (one) => built.push(one),
      worker: { script: join(dir, 'missing.js'), data: { kind: 'snapshot', db: join(dir, 'missing.db'), windows: 'C:/w', providers: ['claude', 'codex'] } },
      now: Date.now,
      log: (line) => logs.push(line),
    });

    builder.schedule();
    await until(() => built.length === 1);
    builder.schedule();
    await until(() => built.length === 2);
    expect(builder.inThread).toBe(true);
    expect(logs).toEqual([expect.stringMatching(/^snapshot worker failed, building on the main thread: /)]);
    await builder.close();
  });

  it('builds on the main thread a build a worker took and never answered, when the worker exits', async () => {
    const store = storeWithItem();
    const script = join(dir, 'exits.cjs');
    const built: Built[] = [];

    // A worker that takes the request and exits without an answer.
    writeFileSync(script, "require('node:worker_threads').parentPort.on('message', () => process.exit(3));");

    const builder = new SnapshotBuilder({
      inputs,
      inThread: (given) => ({ snapshot: buildSnapshot(store, given, BUILT_IN_PROVIDERS), model: readModel(buildSnapshot(store, given, BUILT_IN_PROVIDERS), given.now, 'C:/w', LINK_KINDS, WORK_ACTIONS) }),
      onBuilt: (one) => built.push(one),
      worker: { script, data: { kind: 'snapshot', db: join(dir, 'x.db'), windows: 'C:/w', providers: ['claude', 'codex'] } },
      now: Date.now,
      log: () => undefined,
    });

    builder.schedule();
    await until(() => built.length === 1);
    expect(built[0]!.snapshot.workItems).toHaveLength(1);
    builder.schedule();
    await until(() => built.length === 2);
    await builder.close();
  });

  it('never replaces a build made on demand with an older worker build that answers after it', async () => {
    const store = storeWithItem();
    const script = join(dir, 'slow.cjs');
    const built: Built[] = [];
    let reads = 0;

    const go = join(dir, 'go');

    // A worker that answers each request once the test writes `go`, with a snapshot that says it came from the worker.
    writeFileSync(
      script,
      "const { existsSync } = require('node:fs');\nconst { parentPort } = require('node:worker_threads');\n" +
        `parentPort.on('message', ({ id }) => { const answer = () => existsSync(${JSON.stringify(go)}) ? parentPort.postMessage({ id, snapshot: JSON.stringify({ from: 'worker' }), model: '{}' }) : setTimeout(answer, 10); answer(); });`,
    );

    const builder = new SnapshotBuilder({
      inputs: () => (reads++, inputs()),
      inThread: (given) => ({ snapshot: buildSnapshot(store, given, BUILT_IN_PROVIDERS), model: readModel(buildSnapshot(store, given, BUILT_IN_PROVIDERS), given.now, 'C:/w', LINK_KINDS, WORK_ACTIONS) }),
      onBuilt: (one) => built.push(one),
      worker: { script, data: { kind: 'snapshot', db: join(dir, 'x.db'), windows: 'C:/w', providers: ['claude', 'codex'] } },
      now: Date.now,
      log: () => undefined,
    });

    builder.schedule();
    await until(() => reads === 1);

    const now = builder.buildNow();

    writeFileSync(go, '');
    await until(() => built.length === 1);
    await new Promise((done) => setTimeout(done, 50));
    expect(builder.latest()).toBe(now);
    // The windows get the newer build in place of the older one.
    expect(built).toEqual([now]);

    // A change after the build on demand is built and published as before.
    builder.schedule();
    await until(() => built.length === 2);
    expect(built[1]!.snapshot).toEqual({ from: 'worker' });
    expect(builder.latest()).toBe(built[1]);
    await builder.close();
  });

  it('gives the windows a build made on demand when the worker build that began before it answers with an error', async () => {
    const store = storeWithItem();
    const script = join(dir, 'fails.cjs');
    const built: Built[] = [];
    const logs: string[] = [];
    let reads = 0;
    let fail = true;

    const go = join(dir, 'go');

    // A worker that answers each request once the test writes `go`: with an error while `fail` is set at the request, else with a snapshot that says it came from the worker.
    writeFileSync(
      script,
      "const { existsSync } = require('node:fs');\nconst { parentPort } = require('node:worker_threads');\n" +
        `parentPort.on('message', ({ id, inputs }) => { const answer = () => existsSync(${JSON.stringify(go)}) ? parentPort.postMessage(inputs.fail ? { id, error: 'unreadable' } : { id, snapshot: JSON.stringify({ from: 'worker' }), model: '{}' }) : setTimeout(answer, 10); answer(); });`,
    );

    const builder = new SnapshotBuilder({
      inputs: () => (reads++, { ...inputs(), fail } as ReturnType<typeof inputs>),
      inThread: (given) => ({ snapshot: buildSnapshot(store, given, BUILT_IN_PROVIDERS), model: readModel(buildSnapshot(store, given, BUILT_IN_PROVIDERS), given.now, 'C:/w', LINK_KINDS, WORK_ACTIONS) }),
      onBuilt: (one) => built.push(one),
      worker: { script, data: { kind: 'snapshot', db: join(dir, 'x.db'), windows: 'C:/w', providers: ['claude', 'codex'] } },
      now: Date.now,
      log: (line, level) => logs.push(`${level}: ${line}`),
    });

    builder.schedule();
    await until(() => reads === 1);

    const now = builder.buildNow();

    writeFileSync(go, '');
    // The builder logs a failed build and notifies in the same turn, so each check below runs once the log lands.
    await until(() => logs.length === 1);
    expect(logs).toEqual(['warn: snapshot build failed: Error: unreadable']);
    expect(builder.latest()).toBe(now);
    // The windows get the build on demand once, though the worker build failed.
    expect(built).toEqual([now]);

    // A failed build with no newer build on demand gives the windows nothing.
    builder.schedule();
    await until(() => logs.length === 2);
    expect(built).toEqual([now]);

    // A successful build after them is published once, as before: the next build's notification follows it directly.
    fail = false;
    builder.schedule();
    await until(() => built.length === 2);
    builder.schedule();
    await until(() => built.length === 3);
    expect(built[1]!.snapshot).toEqual({ from: 'worker' });
    expect(built[2]).not.toBe(built[1]);
    expect(builder.latest()).toBe(built[2]);
    expect(logs).toHaveLength(2);
    await builder.close();
  });
});
