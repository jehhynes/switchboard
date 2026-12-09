// A composition root as apps/server/src/main.ts is one, for tests that build snapshots in a worker: a test gives the server its contributions and
// names this file as the snapshot worker script, which, run as the worker, gives the worker the same contributions.
import { claude } from '@volant/claude';
import { codex } from '@volant/codex';
import { linkKindRegistry } from '@volant/domain/links/linkKinds';
import { githubLinkKinds } from '@volant/github/links';
import { BUILT_IN_ACTIONS, isSnapshotWorker, runSnapshotWorker, workActionRegistry } from '@volant/server';

/** The built-in providers, link kinds and work item actions, as apps/server registers them. */
export const CONTRIBUTIONS = { providers: [['claude', claude()], ['codex', codex()]], linkKinds: linkKindRegistry(githubLinkKinds), workActions: workActionRegistry(BUILT_IN_ACTIONS) };

if (isSnapshotWorker()) {
  runSnapshotWorker(CONTRIBUTIONS);
}
