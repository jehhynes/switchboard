// The snapshot worker as a script of its own, for the tsc build; the server bundle runs itself as the worker instead. It registers what
// apps/server/src/main.ts registers for the worker.
import { linkKinds } from '@switchboard/core/linkKinds';
import { githubIssue, githubPullRequest } from '@switchboard/github/links';
import { BUILT_IN_PROVIDERS } from '../runtime.js';
import { runSnapshotWorker } from './snapshotWorker.js';

linkKinds.add('github-pull-request', githubPullRequest);
linkKinds.add('github-issue', githubIssue);

runSnapshotWorker(BUILT_IN_PROVIDERS);
