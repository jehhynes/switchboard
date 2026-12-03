import { linkKinds } from '@switchboard/core/linkKinds';
import { githubIssue, githubPullRequest } from '@switchboard/github/links';
import { startBackground } from './background.js';
import { githubHandlers } from './github/background.js';

// The link kinds the tab group tells pages apart by, in the order a URL is tried.
linkKinds.add('github-pull-request', githubPullRequest);
linkKinds.add('github-issue', githubIssue);
startBackground(githubHandlers);
