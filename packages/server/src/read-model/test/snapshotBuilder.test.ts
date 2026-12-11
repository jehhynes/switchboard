import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readModel } from '../readModel.js';
import { BUILT_IN_PROVIDERS } from '../../test/providers.js';
import { buildSnapshot } from '../snapshot.js';
import { SnapshotBuilder } from '../snapshotBuilder.js';
import type { Session } from '@volant/domain/model';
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
  it("reports a provider's view of a session in modes it does not declare, as the work item's sessions are shown", () => {
    const store = storeWithItem();
    // Claude, declared terminal only, shows its sessions structured.
    const providers = BUILT_IN_PROVIDERS.map(([id, kind]) => [id, id === 'claude' ? { ...kind, view: (session: Session) => ({ ...kind.view(session), modes: { run: 'only', mode: 'structured' } as const }) } : kind] as const);
    const defects: string[] = [];

    try {
      store.sessions.insertSession({ id: 's1', workItemId: 1, kind: 'task', provider: 'claude', cwd: '', state: 'ended', stateAt: T0, stateDetail: null, outcome: null, outcomeDetail: null, startedAt: T0, endedAt: T0, released: false, releasing: false, question: null, reports: [], retiredIds: [], nativeSessionId: null, shortId: null });
      buildSnapshot(store, inputs(), BUILT_IN_PROVIDERS, (reason) => defects.push(reason));
      expect(defects).toEqual([]);
      buildSnapshot(store, inputs(), providers, (reason) => defects.push(reason));
      expect(defects).toEqual(['Provider claude showed session s1 in modes it does not declare: its view runs only structured but the provider declares only terminal.']);
    } finally {
      store.close();
    }
  });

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
      worker: { script: join(dir, 'missing.js'), data: { kind: 'snapshot', db: join(dir, 'missing.db'), windows: 'C:/w' } },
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
      worker: { script, data: { kind: 'snapshot', db: join(dir, 'x.db'), windows: 'C:/w' } },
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
      worker: { script, data: { kind: 'snapshot', db: join(dir, 'x.db'), windows: 'C:/w' } },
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

  it('gives the current build: the latest one while it reflects every change, else one built on the main thread, which the older worker build never replaces', async () => {
    const store = storeWithItem();
    const script = join(dir, 'slow.cjs');
    const built: Built[] = [];
    const go = join(dir, 'go');
    let reads = 0;

    // A worker that answers each request once the test writes `go`, with a snapshot that says it came from the worker.
    writeFileSync(
      script,
      "const { existsSync } = require('node:fs');\nconst { parentPort } = require('node:worker_threads');\n" +
        `parentPort.on('message', ({ id }) => { const answer = () => existsSync(${JSON.stringify(go)}) ? parentPort.postMessage({ id, snapshot: JSON.stringify({ from: 'worker' }), model: '{}' }) : setTimeout(answer, 10); answer(); });`,
    );

    const builder = new SnapshotBuilder({
      // Each read names itself in `configDir`, so a build shows which read it used.
      inputs: () => (reads++, { ...inputs(), configDir: `read-${reads}` }),
      inThread: (given) => ({ snapshot: buildSnapshot(store, given, BUILT_IN_PROVIDERS), model: readModel(buildSnapshot(store, given, BUILT_IN_PROVIDERS), given.now, 'C:/w', LINK_KINDS, WORK_ACTIONS) }),
      onBuilt: (one) => built.push(one),
      worker: { script, data: { kind: 'snapshot', db: join(dir, 'x.db'), windows: 'C:/w' } },
      now: Date.now,
      log: () => undefined,
    });

    writeFileSync(go, '');
    builder.schedule();
    await until(() => built.length === 1);
    // Nothing changed since the worker's build, so it is the current one.
    expect(builder.current()).toBe(built[0]);
    rmSync(go);

    // A change whose worker build has begun but not landed: the current build is made now, with the inputs read now.
    builder.schedule();
    await until(() => reads === 2);

    const current = builder.current();

    expect(current.snapshot.configDir).toBe('read-3');
    expect(builder.current()).toBe(current);
    writeFileSync(go, '');
    await until(() => built.length === 2);
    expect(builder.latest()).toBe(current);
    expect(builder.current().snapshot.configDir).toBe('read-3');
    await builder.close();
  });

  it('gives the windows a build published now once, though an older worker build answers after it, and logs a build or delivery that fails for a scheduled build to replace', async () => {
    const store = storeWithItem();
    const script = join(dir, 'slow.cjs');
    const built: Built[] = [];
    const logs: string[] = [];
    const go = join(dir, 'go');
    let reads = 0;
    let fail = false;
    let refuse = false;

    writeFileSync(
      script,
      "const { existsSync } = require('node:fs');\nconst { parentPort } = require('node:worker_threads');\n" +
        `parentPort.on('message', ({ id }) => { const answer = () => existsSync(${JSON.stringify(go)}) ? parentPort.postMessage({ id, snapshot: JSON.stringify({ from: 'worker' }), model: '{}' }) : setTimeout(answer, 10); answer(); });`,
    );

    const builder = new SnapshotBuilder({
      inputs: () => (reads++, inputs()),
      inThread: (given) => {
        if (fail) {
          throw new Error('unreadable');
        }

        return { snapshot: buildSnapshot(store, given, BUILT_IN_PROVIDERS), model: readModel(buildSnapshot(store, given, BUILT_IN_PROVIDERS), given.now, 'C:/w', LINK_KINDS, WORK_ACTIONS) };
      },
      onBuilt: (one) => {
        if (refuse) {
          refuse = false;
          throw new Error('page gone');
        }

        built.push(one);
      },
      worker: { script, data: { kind: 'snapshot', db: join(dir, 'x.db'), windows: 'C:/w' } },
      now: Date.now,
      log: (line, level) => logs.push(`${level}: ${line}`),
    });

    builder.schedule();
    await until(() => reads === 1);
    builder.publishNow();
    expect(built).toHaveLength(1);
    expect(built[0]!.snapshot).not.toEqual({ from: 'worker' });

    // A build now that fails asks for a worker build, which runs after the older one; the older one's answer is not given to the windows again.
    fail = true;
    builder.publishNow();
    expect(logs).toEqual(['warn: snapshot build failed: Error: unreadable']);
    writeFileSync(go, '');
    await until(() => built.length === 2);
    expect(built[1]!.snapshot).toEqual({ from: 'worker' });

    // A build now the windows could not take is logged and replaced by a worker build.
    fail = false;
    refuse = true;
    builder.publishNow();
    expect(logs.at(-1)).toBe('warn: snapshot delivery failed: Error: page gone');
    await until(() => built.length === 3);
    expect(built[2]!.snapshot).toEqual({ from: 'worker' });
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
      worker: { script, data: { kind: 'snapshot', db: join(dir, 'x.db'), windows: 'C:/w' } },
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
