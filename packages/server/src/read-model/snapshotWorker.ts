import { parentPort, workerData } from 'node:worker_threads';
import type { MessagePort } from 'node:worker_threads';
import { Store } from '@switchboard/core';
import type { ProviderDeclarations } from '@switchboard/core';
import type { LinkKinds } from '@switchboard/core/linkKinds';
import type { WorkActions } from '../work-item-actions/workActions.js';
import { readModel } from './readModel.js';
import { buildSnapshot } from './snapshot.js';
import type { SnapshotInputs } from './snapshot.js';

/** Data the server gives the snapshot worker when it starts it. */
export interface SnapshotWorkerData {
  kind: 'snapshot';
  /** The store's database, which the worker opens read-only. */
  db: string;
  /** The folder of the item windows' workspace files, which the read model names. */
  windows: string;
}

export interface SnapshotRequest {
  id: number;
  inputs: SnapshotInputs;
}

/** The snapshot and its read model (`readModel`) as JSON, which the main thread parses once, or why the build failed. */
export type SnapshotReply = { id: number; snapshot: string; model: string } | { id: number; error: string };

/**
 * Answers each request on the port with a snapshot built from a read-only store and the inputs it carries, its sessions shown by `providers`,
 * its links named by `linkKinds` and its rows offering `actions`.
 */
export function serveSnapshots(port: Pick<MessagePort, 'on' | 'postMessage'>, data: SnapshotWorkerData, providers: ProviderDeclarations, linkKinds: LinkKinds, actions: WorkActions): void {
  let store: Store | null = null;

  port.on('message', (request: SnapshotRequest) => {
    try {
      store ??= Store.openReadOnly(data.db);

      const reader = store;
      // One read transaction, so a commit on the main thread between two queries cannot mix two states.
      const snapshot = reader.readTransaction(() => buildSnapshot(reader, request.inputs, providers));

      port.postMessage({ id: request.id, snapshot: JSON.stringify(snapshot), model: JSON.stringify(readModel(snapshot, request.inputs.now, data.windows, linkKinds, actions)) } satisfies SnapshotReply);
    } catch (error) {
      port.postMessage({ id: request.id, error: error instanceof Error ? error.message : String(error) } satisfies SnapshotReply);
    }
  });
}

/** Whether this thread is the server's snapshot worker, which the server bundle runs as its own worker script. */
export function isSnapshotWorker(): boolean {
  return parentPort !== null && (workerData as Partial<SnapshotWorkerData> | null)?.kind === 'snapshot';
}

/** The snapshot worker's entry, with the providers, link kinds and work item actions the server registers. */
export function runSnapshotWorker(providers: ProviderDeclarations, linkKinds: LinkKinds, actions: WorkActions): void {
  serveSnapshots(parentPort!, workerData as SnapshotWorkerData, providers, linkKinds, actions);
}
