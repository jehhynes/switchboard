import { linkKinds } from '@switchboard/core/linkKinds';
import { githubIssue, githubPullRequest } from '@switchboard/github/links';

// GitHub's link kinds, registered as the hub's composition root (apps/server/src/main.ts) registers them.
linkKinds.add('github-pull-request', githubPullRequest);
linkKinds.add('github-issue', githubIssue);
