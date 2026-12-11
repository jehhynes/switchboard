import { parentPort, workerData } from 'node:worker_threads';
import type { MessagePort } from 'node:worker_threads';
import { Store } from '../db/store.js';
import type { Contributions } from '../contributions.js';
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

/**
 * The snapshot and its read model (`readModel`) as JSON, which the main thread parses once, with each provider defect it found for the server
 * to log; or why the build failed.
 */
export type SnapshotReply = { id: number; snapshot: string; model: string; defects?: string[] } | { id: number; error: string };

/**
 * Answers each request on the port with a snapshot built from a read-only store and the inputs it carries, its sessions shown by `providers`,
 * its links named by `linkKinds` and its rows offering `actions`: the contributions the composition root gives the server too.
 */
export function serveSnapshots(port: Pick<MessagePort, 'on' | 'postMessage'>, data: SnapshotWorkerData, { providers, linkKinds, workActions: actions }: Contributions): void {
  let store: Store | null = null;

  port.on('message', (request: SnapshotRequest) => {
    try {
      store ??= Store.openReadOnly(data.db);

      const reader = store;
      const defects: string[] = [];
      // One read transaction, so a commit on the main thread between two queries cannot mix two states.
      const snapshot = reader.readTransaction(() => buildSnapshot(reader, request.inputs, providers, (reason) => defects.push(reason)));

      port.postMessage({ id: request.id, snapshot: JSON.stringify(snapshot), model: JSON.stringify(readModel(snapshot, request.inputs.now, data.windows, linkKinds, actions)), defects } satisfies SnapshotReply);
    } catch (error) {
      port.postMessage({ id: request.id, error: error instanceof Error ? error.message : String(error) } satisfies SnapshotReply);
    }
  });
}

/** Whether this thread is the server's snapshot worker, which the server bundle runs as its own worker script. */
export function isSnapshotWorker(): boolean {
  return parentPort !== null && (workerData as Partial<SnapshotWorkerData> | null)?.kind === 'snapshot';
}

/** The snapshot worker's entry, with the contributions of the composition root that runs it. */
export function runSnapshotWorker(contributions: Contributions): void {
  serveSnapshots(parentPort!, workerData as SnapshotWorkerData, contributions);
}

