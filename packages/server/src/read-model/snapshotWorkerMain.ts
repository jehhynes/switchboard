// The snapshot worker as a script of its own, for the tsc build; the server bundle runs itself as the worker instead. It registers what
// apps/server/src/main.ts registers for the worker.
import { linkKindRegistry } from '@switchboard/core/linkKinds';
import { githubLinkKinds } from '@switchboard/github/links';
import { BUILT_IN_PROVIDERS } from '../runtime.js';
import { runSnapshotWorker } from './snapshotWorker.js';
import { BUILT_IN_ACTIONS } from '../work-item-actions/builtInActions.js';
import { workActionRegistry } from '../work-item-actions/workActions.js';

runSnapshotWorker(BUILT_IN_PROVIDERS, linkKindRegistry(githubLinkKinds), workActionRegistry(BUILT_IN_ACTIONS));
