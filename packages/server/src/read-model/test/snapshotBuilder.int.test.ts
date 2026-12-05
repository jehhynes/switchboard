import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { readModel } from '../readModel.js';
import { BUILT_IN_PROVIDERS } from '../../runtime.js';
import { buildSnapshot } from '../snapshot.js';
import { SnapshotBuilder } from '../snapshotBuilder.js';
import type { Built } from '../snapshotBuilder.js';
import { inputs, storeWithItem, T0, until } from './snapshotFixtures.js';
import { LINK_KINDS } from '../../test/linkKinds.js';
import { WORK_ACTIONS } from '../../test/workActions.js';

const WORKER = resolve(import.meta.dirname, '../../../dist/read-model/snapshotWorkerMain.js');

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'snapshot-builder-'));
});

afterEach(() => {
  // Windows can hold a file just closed for a moment longer, as its scanner reads it.
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

describe('SnapshotBuilder', () => {
  it('builds in a worker thread from a read-only store the same snapshot and read model the main thread would', async () => {
    const path = join(dir, 'switchboard.db');
    const store = storeWithItem(path);
    const built: Built[] = [];
    const logs: string[] = [];

    store.work.addLink({ ticketId: 1, label: 'Fix', target: 'https://github.com/acme/app/pull/12', reportedAt: T0, mentioned: false });

    const builder = new SnapshotBuilder({
      inputs,
      inThread: () => {
        throw new Error('built on the main thread');
      },
      onBuilt: (one) => built.push(one),
      worker: { script: WORKER, data: { kind: 'snapshot', db: path, windows: 'C:/w', providers: ['claude', 'codex'] } },
      now: Date.now,
      log: (line) => logs.push(line),
    });

    expect(builder.inThread).toBe(false);
    builder.schedule();
    await until(() => built.length === 1);
    expect(built[0]!.snapshot).toEqual(JSON.parse(JSON.stringify(buildSnapshot(store, inputs(), BUILT_IN_PROVIDERS))));
    expect(built[0]!.model).toEqual(JSON.parse(JSON.stringify(readModel(buildSnapshot(store, inputs(), BUILT_IN_PROVIDERS), T0, 'C:/w', LINK_KINDS, WORK_ACTIONS))));
    // What the worker read, as the store holds it.
    expect(built[0]!.snapshot.workItems.map((item) => [item.id, item.ticket.title, item.status])).toEqual([[1, 'Built in a worker', 'running']]);
    expect(built[0]!.model.groups.flatMap((group) => group.rows).map((row) => [row.workItemId, row.title])).toEqual([[1, 'Built in a worker']]);
    // The worker knows GitHub's link kinds, as the main thread does.
    expect(built[0]!.model.groups.flatMap((group) => group.rows).flatMap((row) => row.links.map((link) => [link.kind, link.badge]))).toEqual([['pr', '12']]);
    expect(logs).toEqual([]);
    await builder.close();
    store.close();
  });

  it('answers an unreadable store with the error, which the main thread logs, and builds on demand on the main thread', async () => {
    const store = storeWithItem();
    const logs: string[] = [];
    const builder = new SnapshotBuilder({
      inputs,
      inThread: (given) => ({ snapshot: buildSnapshot(store, given, BUILT_IN_PROVIDERS), model: readModel(buildSnapshot(store, given, BUILT_IN_PROVIDERS), given.now, 'C:/w', LINK_KINDS, WORK_ACTIONS) }),
      onBuilt: () => undefined,
      worker: { script: WORKER, data: { kind: 'snapshot', db: join(dir, 'absent', 'x.db'), windows: 'C:/w', providers: ['claude', 'codex'] } },
      now: Date.now,
      log: (line) => logs.push(line),
    });

    expect(builder.buildNow().snapshot.workItems).toHaveLength(1);
    expect(builder.dirty).toBe(false);

    builder.schedule();
    await until(() => logs.length > 0);
    expect(logs[0]).toMatch(/^snapshot build failed: /);

    await builder.close();
  });
});
